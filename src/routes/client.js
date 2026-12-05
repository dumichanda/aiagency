/** Client-app routes: roster, booking requests, their dates, reviews, content buying. */
import path from 'node:path';
import { config, settings } from '../config.js';
import { db, save } from '../db.js';
import * as flows from '../flows.js';
import * as ch from '../channels.js';
import { clientOnly, contentOf, feedActive, ownsItem, ownerAuth, session, esc } from './shared.js';
import { notify as tgNotify } from '../telegram.js';

export function clientRoutes(r) {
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

  /* ── content shop (buyer side) ── */

  r.get('/content/catalog', clientOnly, (req, res) => {
    const out = [];
    for (const c of db.contacts()) {
      if (!c.rosterActive || !c.content?.enabled) continue;
      const items = (c.content.items || []).filter((x) => !x.hidden);
      out.push({
        creatorKey: c.key,
        name: c.profile?.name || c.pushName,
        city: c.profile?.city || null,
        feedPrice: c.content.feedPrice,
        feedActive: feedActive(req.session.key, c.key),
        items: items.map((x) => ({ id: x.id, price: x.price, caption: x.caption, owned: ownsItem(req.session.key, x.id) })),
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
}
