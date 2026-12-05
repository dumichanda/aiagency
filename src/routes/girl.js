/** Escort-app routes: her profile, check-ins, panic, time-off, content sales. */
import fs from 'node:fs';
import path from 'node:path';
import { config, settings } from '../config.js';
import { db, save } from '../db.js';
import * as flows from '../flows.js';
import * as ch from '../channels.js';
import { escortOnly, contentOf, esc } from './shared.js';
import { notify as tgNotify } from '../telegram.js';

export function girlRoutes(r) {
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
    const ended = db.bookings().filter((b) => b.escortKey === key && (b.timeline || []).some((t) => t.status === 'ended'));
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
      if (b.escortKey !== req.session.key) return res.status(403).json({ error: 'not your booking' });
      const status = String(req.body?.status || '');
      if (!['enroute', 'arrived', 'started', 'ended', 'safe'].includes(status)) return res.status(400).json({ error: 'bad status' });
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
    await tgNotify(`⭐ Escort review of client <b>${esc(b.customerName)}</b> (${esc(b.id)}): ${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}${b.review.note ? '\n' + esc(b.review.note) : ''}`);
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
    await tgNotify(`🌴 <b>${esc(c.profile?.name || c.key)}</b> set time-off: ${esc(from)} → ${esc(to)}${req.body?.note ? ' · ' + esc(req.body.note) : ''}`);
    res.json({ ok: true, timeOff: c.timeOff });
  });

  r.delete('/timeoff/:idx', escortOnly, (req, res) => {
    const c = db.contact(req.session.key);
    if (!c) return res.status(404).json({ error: 'contact gone' });
    c.timeOff.splice(Number(req.params.idx), 1);
    save();
    res.json({ ok: true, timeOff: c.timeOff });
  });

  /* ── content sales (creator side) ── */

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
    content.items.push({ id, ext, price, caption: String(req.body?.caption || '').slice(0, 200), at: new Date().toISOString(), hidden: false });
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
        .map((x) => ({ id: x.id, price: x.price, caption: x.caption, at: x.at, sales: paid.filter((p) => p.itemId === x.id).length })),
      sales: paid.length,
      earningsMonth: month.reduce((s, p) => s + p.creatorShare, 0),
      earningsAll: paid.reduce((s, p) => s + p.creatorShare, 0),
    });
  });
}
