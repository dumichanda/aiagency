/** Owner routes: the dashboard/Mini App — approvals, bookings, content admin, QR. */
import path from 'node:path';
import { config, settings } from '../config.js';
import { db, save } from '../db.js';
import * as flows from '../flows.js';
import * as ch from '../channels.js';
import * as evo from '../evolution.js';
import { ownerOnly, esc } from './shared.js';
import { notify as tgNotify } from '../telegram.js';

export function ownerRoutes(r) {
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
    const all = [...db.contacts()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 50);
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
      await tgNotify(`💸 Deposit received for <b>${esc(b.id)}</b> (${esc(b.customerName)}).`);
    }),
  );

  r.post('/bookings/:id/confirm', ownerOnly, act((req) => flows.decideBooking(req.params.id, 'confirm', 'dashboard')));
  r.post('/bookings/:id/decline', ownerOnly, act((req) => flows.decideBooking(req.params.id, 'decline', 'dashboard')));

  /* ── content admin ── */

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
    if (client) await ch.send(client, `Your Nandi content access is open 💜 (${p.type === 'feed' ? 'monthly feed' : 'your purchase'} — enjoy!)`);
    if (creator) await ch.send(creator, `Content sale 💜 R${p.amount} → your R${p.creatorShare}.`);
    await tgNotify(`🎬 Content purchase <b>${esc(p.id)}</b> marked paid — client and creator notified.`);
    res.json({ ok: true });
  });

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
}
