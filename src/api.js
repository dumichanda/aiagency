import { Router } from 'express';
import crypto from 'node:crypto';
import { config, settings } from './config.js';
import { db } from './db.js';
import * as flows from './flows.js';
import * as evo from './evolution.js';

/**
 * REST API for the Telegram Mini App dashboard (and any browser).
 * Auth: either a valid Telegram Mini App initData signature from an owner,
 * or the dashboard token (X-App-Token header / ?token=).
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

function auth(req) {
  const initData = req.header('x-telegram-init-data');
  if (initData && config.telegram.token) {
    const user = verifyInitData(initData);
    if (user && config.telegram.ownerIds.includes(user.id)) return true;
  }
  const token = req.header('x-app-token') || req.query.token;
  return Boolean(token && db.state.meta?.appToken && token === db.state.meta.appToken);
}

export function apiRouter() {
  const r = Router();

  r.use((req, res, next) => (auth(req) ? next() : res.status(401).json({ error: 'unauthorised' })));

  r.get('/status', (_req, res) => {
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
      },
      hasQr: Boolean(db.state.lastQr),
    });
  });

  r.get('/pending', async (_req, res) => {
    const { candidates, bookings } = flows.pendingData();
    res.json({
      candidates: await Promise.all(candidates.map(flows.serializeContact)),
      bookings: bookings.map(flows.serializeBooking),
    });
  });

  r.get('/bookings', (_req, res) => {
    res.json(db.bookings().slice(0, 100).map(flows.serializeBooking));
  });

  r.get('/roster', async (_req, res) => {
    const roster = db.contacts().filter((c) => c.rosterActive && c.stage === 'active');
    res.json(await Promise.all(roster.map(flows.serializeContact)));
  });

  r.get('/contacts', async (_req, res) => {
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

  r.get('/contacts/:key', async (req, res) => {
    const c = db.contact(req.params.key);
    if (!c) return res.status(404).json({ error: 'not found' });
    res.json(await flows.serializeContact(c));
  });

  r.post('/contacts/:key/approve', async (req, res) => {
    try {
      await flows.decideContact(req.params.key, 'approve', 'dashboard');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/contacts/:key/reject', async (req, res) => {
    try {
      await flows.decideContact(req.params.key, 'reject', 'dashboard');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/bookings/:id/confirm', async (req, res) => {
    try {
      await flows.decideBooking(req.params.id, 'confirm', 'dashboard');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/bookings/:id/decline', async (req, res) => {
    try {
      await flows.decideBooking(req.params.id, 'decline', 'dashboard');
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/qr', async (_req, res) => {
    if (db.state.lastQr) return res.json(db.state.lastQr);
    // no QR stored yet — ask Evolution for a fresh one (instance waiting to be linked)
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

  return r;
}
