/** Shared route helpers: auth middlewares, escaping, content-shop lookups. */
import crypto from 'node:crypto';
import { config, settings } from '../config.js';
import { db, save } from '../db.js';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Verify Telegram Mini App initData (HMAC-SHA256 with the bot token). */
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

export function ownerAuth(req) {
  const initData = req.header('x-telegram-init-data');
  if (initData && config.telegram.token) {
    const user = verifyInitData(initData);
    if (user && config.telegram.ownerIds.includes(user.id)) return true;
  }
  const token = req.header('x-app-token') || req.query.token;
  return Boolean(token && db.state.meta?.appToken && token === db.state.meta.appToken);
}

export function session(req) {
  const t = req.header('x-session-token');
  const s = t && db.state.appTokens?.[t];
  if (s && Date.now() - Date.parse(s.at) > 30 * 86400_000) {
    delete db.state.appTokens[t];
    save();
    return null;
  }
  return s || null;
}

export const ownerOnly = (req, res, next) => (ownerAuth(req) ? next() : res.status(401).json({ error: 'unauthorised' }));
export const sessionOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  req.session = s;
  next();
};
export const escortOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  if (s.role !== 'escort') return res.status(403).json({ error: 'escorts only' });
  req.session = s;
  next();
};
export const clientOnly = (req, res, next) => {
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'please log in' });
  if (s.role !== 'client') return res.status(403).json({ error: 'clients only' });
  req.session = s;
  next();
};

/* ── content-shop lookups (creator, buyer and owner views share these) ── */

export function contentOf(c) {
  if (!c.content) c.content = { enabled: false, consentAt: null, feedPrice: null, items: [] };
  return c.content;
}

export function feedActive(clientKey, creatorKey) {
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

export function ownsItem(clientKey, itemId) {
  return (db.state.purchases || []).some(
    (p) => p.type === 'item' && p.itemId === itemId && p.clientKey === clientKey && p.status === 'paid',
  );
}
