/** Auth routes: one-time WhatsApp-code logins for the escort/client apps. */
import crypto from 'node:crypto';
import { db, save } from '../db.js';
import * as ch from '../channels.js';
import { sessionOnly } from './shared.js';

export function authRoutes(r) {
  {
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
  };
}
