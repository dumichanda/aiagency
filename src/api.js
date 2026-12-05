import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, settings } from './config.js';
import { db, save } from './db.js';
import * as flows from './flows.js';
import * as ch from './channels.js';
import * as evo from './evolution.js';
import { notify as tgNotify } from './telegram.js';

/**
 * REST API for the three apps + dashboard.
 *
 * Auth:
 *  - owner: Telegram Mini App initData signature, or the dashboard token (X-App-Token)
 *  - escort / client app: session token from POST /api/auth/login (X-Session-Token)
 *    — logins are verified by a one-time code the agent SENDS to the person's
 *    own WhatsApp/Telegram, so nobody can log in as someone else.
 */

export function verifyInitData(initData) {
  try {
    const secret = crypto.createHmac('sha256', config.telegram.token).update('WebAppData').digest();
    const pairs = String(initData).split('&').filter((p) => !p.startsWith('hash='));
    pairs.sort();
    const dataCheckString = pairs.join('\n');
    const hash = new URLSearchParams(String(initData)).get('hash');
    const computed = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
    if (!hash || computed !== hash) return null;
    const userRaw = new URLSearchParams(String(initData)).get('user');
    return userRaw ? JSON.parse(userRaw) : null;
  } catch {
    return null;
  }
}

function ownerAuth(req) {
  const initData = req.header('x-telegram-init-data');
  if (initData && config.telegram.token) {
    const user = verifyInitData(initData);
    if (user && config.telegram.ownerIds.includes(user.id)) return true;
  }
  const token = req.header('x-app-token') || req.query.token;
  return Boolean(token && db.state.meta?.appToken && token === db.state.meta.appToken);
}

function session(req) {
  const t = req.header('x-session-token');
  const s = t && db.state.appTokens?.[t];
  if (s && Date.now() - Date.parse(s.at) > 30 * 86400_000) {
    delete db.state.appTokens[t];
    save();
    return null;
  }
  return s || null;
}

const ownerOnly = (req, res, next) => (ownerAuth(req) ? next() : res.status(401).json({ error: 'unauthorised' }));
const sessionOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  req.session = s;
  next();
};
const escortOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  if (s.role !== 'escort') return res.status(403).json({ error: 'escorts only' });
  req.session = s;
  next();
};
const clientOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  if (s.role !== 'client') return res.status(403).json({ error: 'clients only' });
  req.session = s;
  next();
};

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function apiRouter() {
  const r = Router();

  r.post('/auth/code', async (req, res) => {
    try {
      const phone = String(req.body?.phone || '').trim();
      const role = req.body?.role === 'client' ? 'client' : 'escort';
      if (!phone) return res.status(400).json({ error: 'phone required' });
      const prev = db.state.loginCodes[phone];
      if (prev?.sentAt && Date.now() - Date.parse(prev.sentAt) < 60_000) {
        return res.status(429).json({ error: 'a code was just sent — wait a minute' });
      }
      const contact = db.byPhone(phone);
      if (!contact) {
        return res.status(404).json({ error: 'This number is not registered yet — message the agency on WhatsApp first.' });
      }
      if (role === 'escort' && !contact.rosterActive) {
        return res.status(403).json({ error: 'This number is not on the roster yet.' });
      }
      const code = String(crypto.randomInt(1000, 9999));
      db.state.loginCodes[phone] = { code, key: contact.key, role, at: new Date().toISOString(), sentAt: new Date().toISOString(), tries: 0 };
      save();
      await ch.send(contact, `Your agency app code: ${code} (valid 15 minutes)`);
      res.json({ sent: true, channel: contact.channel, name: contact.profile?.name || contact.pushName || null });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  r.post('/auth/login', (req, res) => {
    const phone = String(req.body?.phone || '').trim();
    const code = String(req.body?.code || '').trim();
    const entry = db.state.loginCodes[phone];
    if (!entry || entry.code !== code || Date.now() - Date.parse(entry.at) > 15 * 60_000) {
      if (entry) {
        entry.tries = (entry.tries || 0) + 1;
        if (entry.tries >= 5) delete db.state.loginCodes[phone]; // brute force: code invalidated, request a new one
        save();
      }
      return res.status(401).json({ error: 'wrong or expired code' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    db.state.appTokens[token] = { key: entry.key, role: entry.role, at: new Date().toISOString() };
    delete db.state.loginCodes[phone];
    save();
    const c = db.contact(entry.key);
    res.json({
      token,
      role: entry.role,
      key: entry.key,
      name: c?.profile?.name || c?.pushName || phone,
      verified: c?.verified?.status === 'verified',
    });
  });

  r.post('/auth/logout', sessionOnly, (req, res) => {
    delete db.state.appTokens[req.header('x-session-token')];
    save();
    res.json({ ok: true });
  });

  /* ── escort app ─────────────────────────────────────────────── */

  function girlBookings(key, name) {
    return db
      .bookings()
      .filter(
        (b) =>
          b.escortKey === key ||
          (!b.escortKey && name && String(b.companion || '').toLowerCase() === String(name).toLowerCase()),
      )
      .map(flows.serializeBooking);
  }

  function earningsFor(key) {
    const now = Date.now();
    const ended = db
      .bookings()
      .filter((b) => b.escortKey === key && (b.timeline || []).some((t) => t.status === 'ended'));
    const small = (b) => ({
      id: b.id,
      date: b.date,
      time: b.time,
      duration: b.duration,
      customerName: b.customerName,
      amount: b.amount || null,
      reviewed: Boolean(b.review),
      endedAt: (b.timeline.find((t) => t.status === 'ended') || {}).at || null,
    });
    let weekTotal = 0;
    let monthTotal = 0;
    let allTotal = 0;
    const week = [];
    const month = [];
    for (const b of ended) {
      const at = Date.parse((b.timeline.find((t) => t.status === 'ended') || {}).at || b.updatedAt);
      const amt = b.amount || 0;
      allTotal += amt;
      if (now - at <= 7 * 86400_000) {
        week.push(small(b));
        weekTotal += amt;
      }
      if (now - at <= 31 * 86400_000) {
        month.push(small(b));
        monthTotal += amt;
      }
    }
    return { weekTotal, monthTotal, allTotal, dates: ended.length, week, month };
  }

  r.get('/me', escortOnly, async (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const tier = settings.memberships?.tiers?.[c.membership?.tier || 'payg'] || { label: 'Pay as you go', monthly: 0 };
    res.json({
      key: c.key,
      name: c.profile?.name || c.pushName,
      profile: c.profile,
      photos: (await Promise.all((c.photos || []).map((p) => ch.photoHttpUrl(p)))).filter(Boolean),
      membership: { tier: c.membership?.tier || 'payg', label: tier.label, monthly: tier.monthly, split: tier.split, paidUntil: c.membership?.paidUntil || null },
      verified: c.verified || null,
      timeOff: c.timeOff || [],
      bookings: girlBookings(c.key, c.profile?.name),
      earnings: earningsFor(c.key),
    });
  });

  r.post('/bookings/:id/checkin', escortOnly, async (req, res) => {
    try {
      const b = db.getBooking(req.params.id);
      if (!b) return res.status(404).json({ error: 'unknown booking' });
      const mine = b.escortKey === req.session.key;
      if (!mine) return res.status(403).json({ error: 'not your booking' });
      const status = String(req.body?.status || '');
      if (!['enroute', 'arrived', 'started', 'ended', 'safe'].includes(status))
        return res.status(400).json({ error: 'bad status' });
      const out = await flows.checkIn(req.params.id, status, req.body?.note, req.session.key);
      res.json(flows.serializeBooking(out));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/bookings/:id/review', escortOnly, async (req, res) => {
    const b = db.getBooking(req.params.id);
    if (!b) return res.status(404).json({ error: 'unknown booking' });
    if (b.escortKey !== req.session.key) return res.status(403).json({ error: 'not your booking' });
    const stars = Math.max(1, Math.min(5, Number(req.body?.stars) || 0));
    if (!stars) return res.status(400).json({ error: 'stars 1-5 required' });
    b.review = { stars, note: String(req.body?.note || '').slice(0, 500), at: new Date().toISOString() };
    b.updatedAt = new Date().toISOString();
    save();
    const { notify } = await import('./telegram.js');
    await notify(`⭐ Escort review of client <b>${esc(b.customerName)}</b> (${esc(b.id)}): ${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}${b.review.note ? '\n' + esc(b.review.note) : ''}`);
    res.json({ ok: true });
  });

  r.post('/panic', escortOnly, async (req, res) => {
    try {
      const p = await flows.panic(req.session.key, { location: req.body?.location, bookingId: req.body?.bookingId });
      res.json(p);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/timeoff', escortOnly, async (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const from = String(req.body?.from || '');
    const to = String(req.body?.to || from);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return res.status(400).json({ error: 'dates must be YYYY-MM-DD' });
    }
    c.timeOff = c.timeOff || [];
    c.timeOff.push({ from, to, note: String(req.body?.note || '').slice(0, 200) });
    save();
    const { notify } = await import('./telegram.js');
    await notify(`🌴 <b>${esc(c.profile?.name || c.key)}</b> set time-off: ${esc(from)} → ${esc(to)}${req.body?.note ? ' · ' + esc(req.body.note) : ''}`);
    res.json({ ok: true, timeOff: c.timeOff });
  });

  r.delete('/timeoff/:idx', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    c.timeOff.splice(Number(req.params.idx), 1);
    save();
    res.json({ ok: true, timeOff: c.timeOff });
  });

  /* ── client app ─────────────────────────────────────────────── */

  r.get('/client/roster', clientOnly, async (_req, res) => {
    const roster = db.contacts().filter((c) => c.rosterActive && c.stage === 'active');
    res.json(
      await Promise.all(
        roster.map(async (c) => ({
          key: c.key,
          name: c.profile?.name || c.pushName,
          city: c.profile?.city || null,
          availability: c.profile?.availability || null,
          verified: c.verified?.status === 'verified',
          photos: (await Promise.all((c.photos || []).map((p) => ch.photoHttpUrl(p)))).filter(Boolean).slice(0, 3),
        })),
      ),
    );
  });

  r.post('/client/request', clientOnly, async (req, res) => {
    try {
      const contact = db.contact(req.session.key);
      if (!contact) return res.status(404).json({ error: 'contact gone' });
      const f = req.body || {};
      const text =
        `I'd like to book a date${f.companion ? ` with ${f.companion}` : ''}` +
        (f.date ? ` for ${f.date}` : '') +
        (f.time ? ` at ${f.time}` : '') +
        (f.duration ? `, ${f.duration}` : '') +
        (f.location ? `, at ${f.location}` : '') +
        (f.notes ? `. ${f.notes}` : '');
      // repeat clients: clear the old booking fields and re-run the intake
      if (contact.type === 'customer' && ['booked', 'idle', 'active'].includes(contact.stage)) {
        for (const k of ['date', 'time', 'duration', 'location']) delete contact.profile[k];
        contact.stage = 'screening';
        save();
      }
      await flows.receive(contact, { text, caption: '', mediaType: null, mediaUrl: null, fileId: null, mimetype: null });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  r.get('/client/bookings', clientOnly, (req, res) => {
    res.json(db.bookings().filter((b) => b.customerKey === req.session.key).map(flows.serializeBooking));
  });

  r.post('/bookings/:id/client-review', clientOnly, (req, res) => {
    const b = db.getBooking(req.params.id);
    if (!b || b.customerKey !== req.session.key) return res.status(404).json({ error: 'unknown booking' });
    const stars = Math.max(1, Math.min(5, Number(req.body?.stars) || 0));
    if (!stars) return res.status(400).json({ error: 'stars 1-5 required' });
    b.clientReview = { stars, note: String(req.body?.note || '').slice(0, 500), at: new Date().toISOString() };
    b.updatedAt = new Date().toISOString();
    save();
    res.json({ ok: true });
  });

  /* ── owner (dashboard / Mini App) ───────────────────────────── */

  r.get('/status', ownerOnly, (_req, res) => {
    const contacts = db.contacts();
    res.json({
      agency: settings.agency?.name || 'Agency',
      connection: db.state.connection,
      counts: {
        contacts: contacts.length,
        candidates: contacts.filter((c) => c.type === 'candidate').length,
        customers: contacts.filter((c) => c.type === 'customer').length,
        awaitingDecision: contacts.filter((c) => c.stage === 'awaiting_decision').length,
        pendingBookings: db.bookings({ status: 'pending' }).length,
        confirmedBookings: db.bookings({ status: 'confirmed' }).length,
        roster: contacts.filter((c) => c.rosterActive && c.stage === 'active').length,
        unverifiedEscorts: contacts.filter((c) => c.rosterActive && c.verified?.status !== 'verified').length,
        panics: db.state.panics.length,
      },
      hasQr: Boolean(db.state.lastQr),
    });
  });

  r.get('/pending', ownerOnly, async (_req, res) => {
    const { candidates, bookings } = flows.pendingData();
    res.json({
      candidates: await Promise.all(candidates.map(flows.serializeContact)),
      bookings: bookings.map(flows.serializeBooking),
    });
  });

  r.get('/bookings', ownerOnly, (_req, res) => {
    res.json(db.bookings().slice(0, 200).map(flows.serializeBooking));
  });

  r.get('/roster', ownerOnly, async (_req, res) => {
    const roster = db.contacts().filter((c) => c.rosterActive && c.stage === 'active');
    res.json(await Promise.all(roster.map(flows.serializeContact)));
  });

  r.get('/contacts', ownerOnly, async (_req, res) => {
    const all = [...db.contacts()]
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 50);
    const out = await Promise.all(
      all.map(async (c) => {
        const s = await flows.serializeContact(c);
        delete s.conversation;
        return s;
      }),
    );
    res.json(out);
  });

  r.get('/contacts/:key', ownerOnly, async (req, res) => {
    const c = db.contact(req.params.key);
    if (!c) return res.status(404).json({ error: 'not found' });
    res.json(await flows.serializeContact(c));
  });

  r.get('/panics', ownerOnly, (_req, res) => res.json(db.state.panics || []));

  r.get('/earnings', ownerOnly, (_req, res) => {
    const escorts = db.contacts().filter((c) => c.rosterActive);
    res.json(
      escorts.map((c) => {
        const b = db.bookings().filter((x) => x.escortKey === c.key && (x.timeline || []).some((t) => t.status === 'ended'));
        const total = b.reduce((s, x) => s + (x.amount || 0), 0);
        return { key: c.key, name: c.profile?.name || c.pushName, dates: b.length, total };
      }),
    );
  });

  const act = (fn) => async (req, res) => {
    try {
      await fn(req);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  };

  r.post('/contacts/:key/approve', ownerOnly, act((req) => flows.decideContact(req.params.key, 'approve', 'dashboard')));
  r.post('/contacts/:key/reject', ownerOnly, act((req) => flows.decideContact(req.params.key, 'reject', 'dashboard')));

  r.post(
    '/contacts/:key/verify',
    ownerOnly,
    act(async (req) => {
      const c = db.contact(req.params.key);
      if (!c) throw new Error('unknown contact');
      c.verified = { status: 'verified', at: new Date().toISOString(), by: 'dashboard' };
      save();
      await ch.send(c, "You're video-verified ✅ Thank you!");
    }),
  );

  r.post(
    '/contacts/:key/membership',
    ownerOnly,
    act(async (req) => {
      const c = db.contact(req.params.key);
      if (!c) throw new Error('unknown contact');
      const tier = String(req.body?.tier || '');
      if (!settings.memberships?.tiers?.[tier]) throw new Error('unknown tier ' + tier);
      const months = Math.max(0, Math.min(12, Number(req.body?.months) || 1));
      c.membership = c.membership || { tier: 'payg', paidUntil: null, history: [] };
      c.membership.tier = tier;
      if (tier === 'payg' || !months) {
        c.membership.paidUntil = null;
      } else {
        const base = c.membership.paidUntil && Date.parse(c.membership.paidUntil) > Date.now() ? Date.parse(c.membership.paidUntil) : Date.now();
        c.membership.paidUntil = new Date(base + months * 31 * 86400_000).toISOString();
      }
      c.membership.history.push({ tier, months, at: new Date().toISOString() });
      save();
      const t = settings.memberships.tiers[tier];
      await ch.send(
        c,
        tier === 'payg'
          ? 'Your plan is now Pay-as-you-go (70/30 split). 💜'
          : `Your ${t.label} plan is active 💜 (${t.split} split${c.membership.paidUntil ? `, paid until ${new Date(c.membership.paidUntil).toLocaleDateString('en-ZA')}` : ''}).`,
      );
    }),
  );

  r.post(
    '/bookings/:id/assign',
    ownerOnly,
    act(async (req) => {
      const b = db.getBooking(req.params.id);
      if (!b) throw new Error('unknown booking');
      const escort = db.contact(String(req.body?.escortKey || ''));
      if (!escort || !escort.rosterActive) throw new Error('unknown roster escort');
      b.escortKey = escort.key;
      b.companion = escort.profile?.name || b.companion;
      b.updatedAt = new Date().toISOString();
      save();
    }),
  );

  r.post(
    '/bookings/:id/deposit',
    ownerOnly,
    act(async (req) => {
      const b = db.getBooking(req.params.id);
      if (!b) throw new Error('unknown booking');
      b.deposit = { ...(b.deposit || {}), receivedAt: new Date().toISOString() };
      b.updatedAt = new Date().toISOString();
      save();
      const { notify } = await import('./telegram.js');
      await notify(`💸 Deposit received for <b>${esc(b.id)}</b> (${esc(b.customerName)}).`);
    }),
  );

  r.post('/bookings/:id/confirm', ownerOnly, act((req) => flows.decideBooking(req.params.id, 'confirm', 'dashboard')));
  r.post('/bookings/:id/decline', ownerOnly, act((req) => flows.decideBooking(req.params.id, 'decline', 'dashboard')));

  r.get('/qr', ownerOnly, async (_req, res) => {
    if (db.state.lastQr) return res.json(db.state.lastQr);
    try {
      const qr = await evo.connectInstance();
      const b64 = qr?.base64 || qr?.qrcode?.base64 || null;
      if (b64)
        return res.json({
          base64: String(b64).replace(/^data:image\/png;base64,/, ''),
          at: new Date().toISOString(),
          fresh: true,
        });
    } catch {
      /* not configured, or WhatsApp already connected */
    }
    res.json(null);
  });

  /* ── content shop (opt-in passive income for creators) ────────── */

  function contentOf(c) {
    if (!c.content) c.content = { enabled: false, consentAt: null, feedPrice: null, items: [] };
    return c.content;
  }

  function feedActive(clientKey, creatorKey) {
    const days = Number(settings.content?.feedDays || 31);
    return (db.state.purchases || []).some(
      (p) =>
        p.type === 'feed' &&
        p.creatorKey === creatorKey &&
        p.clientKey === clientKey &&
        p.status === 'paid' &&
        Date.now() - Date.parse(p.paidAt) < days * 86400_000,
    );
  }

  function ownsItem(clientKey, itemId) {
    return (db.state.purchases || []).some(
      (p) => p.type === 'item' && p.itemId === itemId && p.clientKey === clientKey && p.status === 'paid',
    );
  }

  r.post('/content/optin', escortOnly, async (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const content = contentOf(c);
    content.enabled = Boolean(req.body?.enabled);
    if (content.enabled && !content.consentAt) content.consentAt = new Date().toISOString();
    save();
    await tgNotify(`🎬 <b>${esc(c.profile?.name || c.key)}</b> ${content.enabled ? 'opted IN to content sales (consent logged)' : 'opted OUT of content sales'}.`);
    res.json({ ok: true, enabled: content.enabled, consentAt: content.consentAt });
  });

  r.post('/content/settings', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const content = contentOf(c);
    const price = Number(req.body?.feedPrice);
    content.feedPrice = Number.isFinite(price) && price > 0 ? price : null;
    save();
    res.json({ ok: true, feedPrice: content.feedPrice });
  });

  r.post('/content/item', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const content = contentOf(c);
    if (!content.enabled) return res.status(400).json({ error: 'enable content sales first' });
    const price = Number(req.body?.price);
    if (!(price >= 0)) return res.status(400).json({ error: 'price required' });
    const data = String(req.body?.dataBase64 || '');
    if (!data) return res.status(400).json({ error: 'file required' });
    if (data.length > 14_000_000) return res.status(413).json({ error: 'file too large (max about 10 MB)' });
    const id = 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const ext =
      (String(req.body?.name || 'photo.jpg')
        .split('.')
        .pop() || 'jpg')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '') || 'jpg';
    try {
      fs.mkdirSync(path.join(config.dataDir, 'content'), { recursive: true });
      fs.writeFileSync(path.join(config.dataDir, 'content', `${id}.${ext}`), Buffer.from(data, 'base64'));
    } catch (err) {
      return res.status(500).json({ error: 'save failed: ' + err.message });
    }
    content.items.push({
      id,
      ext,
      price,
      caption: String(req.body?.caption || '').slice(0, 200),
      at: new Date().toISOString(),
      hidden: false,
    });
    save();
    db.logEvent('content_upload', { creator: c.key, item: id });
    res.json({ ok: true, id });
  });

  r.delete('/content/item/:id', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const content = contentOf(c);
    const idx = content.items.findIndex((x) => x.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'not found' });
    const [item] = content.items.splice(idx, 1);
    save();
    try {
      fs.rmSync(path.join(config.dataDir, 'content', `${item.id}.${item.ext}`), { force: true });
    } catch {}
    res.json({ ok: true });
  });

  r.get('/content/my', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    const content = contentOf(c);
    const paid = (db.state.purchases || []).filter((p) => p.creatorKey === c.key && p.status === 'paid');
    const now = Date.now();
    const month = paid.filter((p) => now - Date.parse(p.paidAt) <= 31 * 86400_000);
    res.json({
      enabled: content.enabled,
      consentAt: content.consentAt,
      feedPrice: content.feedPrice,
      share: Number(settings.content?.creatorShare ?? 70),
      items: (content.items || [])
        .filter((x) => !x.hidden)
        .map((x) => ({
          id: x.id,
          price: x.price,
          caption: x.caption,
          at: x.at,
          sales: paid.filter((p) => p.itemId === x.id).length,
        })),
      sales: paid.length,
      earningsMonth: month.reduce((s, p) => s + p.creatorShare, 0),
      earningsAll: paid.reduce((s, p) => s + p.creatorShare, 0),
    });
  });

  r.get('/content/catalog', clientOnly, (_req, res) => {
    const out = [];
    for (const c of db.contacts()) {
      if (!c.rosterActive || !c.content?.enabled) continue;
      const items = (c.content.items || []).filter((x) => !x.hidden);
      out.push({
        creatorKey: c.key,
        name: c.profile?.name || c.pushName,
        city: c.profile?.city || null,
        feedPrice: c.content.feedPrice,
        feedActive: feedActive(_req.session.key, c.key),
        items: items.map((x) => ({ id: x.id, price: x.price, caption: x.caption, owned: ownsItem(_req.session.key, x.id) })),
      });
    }
    res.json(out);
  });

  r.post('/content/buy', clientOnly, async (req, res) => {
    const me = db.contact(req.session.key);
    if (!me) return res.status(404).json({ error: 'contact gone' });
    const creator = db.contact(String(req.body?.creatorKey || ''));
    if (!creator?.content?.enabled) return res.status(400).json({ error: 'creator is not selling content' });
    const feed = Boolean(req.body?.feed);
    const item = feed ? null : (creator.content.items || []).find((x) => x.id === req.body?.itemId);
    if (!feed && !item) return res.status(404).json({ error: 'item not found' });
    const amount = feed ? Number(creator.content.feedPrice || 0) : Number(item.price || 0);
    if (!(amount > 0)) return res.status(400).json({ error: 'price not set yet' });
    if (!feed && ownsItem(req.session.key, item.id)) return res.json({ ok: true, already: true });
    const share = Number(settings.content?.creatorShare ?? 70);
    const p = {
      id: 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      type: feed ? 'feed' : 'item',
      creatorKey: creator.key,
      clientKey: req.session.key,
      clientName: me.profile?.name || me.pushName || '',
      creatorName: creator.profile?.name || creator.key,
      itemId: item?.id || null,
      caption: item?.caption || (feed ? 'monthly feed' : ''),
      amount,
      creatorShare: Math.round((amount * share) / 100),
      status: 'pending',
      at: new Date().toISOString(),
      paidAt: null,
    };
    db.state.purchases.unshift(p);
    save();
    db.logEvent('content_buy', { purchase: p.id, client: p.clientKey, creator: p.creatorKey, amount });
    await tgNotify(
      `🎬 <b>Content purchase</b> — ${esc(p.clientName)} wants ${feed ? esc(p.creatorName) + '’s monthly feed' : '“' + esc(p.caption || 'an item') + '” from ' + esc(p.creatorName)} · R${amount}.\nConfirm when the eWallet/voucher lands (dashboard → Content → Mark paid).`,
    );
    res.json({ ok: true, purchase: p.id });
  });

  r.get('/content/purchases', clientOnly, (req, res) => {
    res.json((db.state.purchases || []).filter((p) => p.clientKey === req.session.key));
  });

  r.get('/content/media/:id', async (req, res) => {
    const id = req.params.id;
    let item = null;
    let creator = null;
    for (const c of db.contacts()) {
      const it = (c.content?.items || []).find((x) => x.id === id);
      if (it) {
        item = it;
        creator = c;
        break;
      }
    }
    if (!item) return res.status(404).json({ error: 'not found' });
    const s = session(req);
    const allowed =
      (s && s.role === 'escort' && s.key === creator.key) ||
      (s && s.role === 'client' && (ownsItem(s.key, id) || feedActive(s.key, creator.key))) ||
      ownerAuth(req);
    if (!allowed) return res.status(403).json({ error: 'buy it first 💜' });
    res.setHeader('cache-control', 'no-store');
    res.sendFile(path.join(config.dataDir, 'content', `${item.id}.${item.ext}`));
  });

  r.get('/content/admin', ownerOnly, (_req, res) => {
    const creators = db.contacts()
      .filter((c) => c.content?.enabled)
      .map((c) => ({
        key: c.key,
        name: c.profile?.name || c.key,
        feedPrice: c.content.feedPrice,
        items: (c.content.items || []).filter((x) => !x.hidden).length,
      }));
    const all = db.state.purchases || [];
    const paid = all.filter((p) => p.status === 'paid');
    res.json({
      creators,
      pending: all.filter((p) => p.status === 'pending'),
      paidCount: paid.length,
      paidTotal: paid.reduce((s, p) => s + p.amount, 0),
      creatorPayoutTotal: paid.reduce((s, p) => s + p.creatorShare, 0),
    });
  });

  r.post('/content/purchase/:id/paid', ownerOnly, async (req, res) => {
    const p = (db.state.purchases || []).find((x) => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'not found' });
    if (p.status !== 'paid') {
      p.status = 'paid';
      p.paidAt = new Date().toISOString();
      save();
    }
    const client = db.contact(p.clientKey);
    const creator = db.contact(p.creatorKey);
    if (client)
      await ch.send(client, `Your Nandi content access is open 💜 (${p.type === 'feed' ? 'monthly feed' : 'your purchase'} — enjoy!)`);
    if (creator) await ch.send(creator, `Content sale 💜 R${p.amount} → your R${p.creatorShare}.`);
    await tgNotify(`🎬 Content purchase <b>${esc(p.id)}</b> marked paid — client and creator notified.`);
    res.json({ ok: true });
  });

  return r;
}
