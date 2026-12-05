/**
 * Inbound: WhatsApp webhook events, Telegram contacts, the shared receive/route
 * core, escort check-ins and the panic button. Side effects go through `io`
 * (defaults to the real WhatsApp/Telegram adapters).
 */
import { config, settings } from './config.js';
import { db, save } from './db.js';
import * as llm from './llm.js';
import * as tg from './telegram.js';
import * as ch from './channels.js';
import { defaultIo } from './io.js';
import { esc, nowIso } from './util.js';
import {
  FIELD_QUESTIONS,
  classify,
  greetingFor,
  missingFields,
  mergeExtracted,
  buildScreeningPrompt,
  historyFor,
  supportReply,
} from './screening.js';
import { finalize } from './decisions.js';

export async function handleEvolutionEvent(evt) {
  const event = String(evt?.event || '').toLowerCase();
  if (event === 'messages.upsert') return onWaMessage(evt);
  if (event === 'connection.update') return onConnection(evt);
  if (event.startsWith('qrcode')) return onQr(evt);
}

async function onWaMessage(evt) {
  const msg = evt?.data;
  const key = msg?.key || {};
  const jid = key.remoteJid || '';
  if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) return;
  const phone = jid.split('@')[0];
  if (!phone) return;

  const msgId = key.id || `${jid}:${msg?.messageTimestamp || ''}`;
  if (db.seenMessage(msgId)) return;

  if (key.fromMe) {
    if (db.wasSentByUs(msgId)) return;
    // the owner replied manually from WhatsApp Web / the phone → pause the AI here
    const contact = db.upsertContact({ key: ch.contactKey('wa', phone), channel: 'wa', phone });
    const text = extractWaMessage(msg).text;
    db.addMessage(contact.key, { role: 'owner', content: text || '[manual reply]' });
    contact.pausedUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    save();
    db.logEvent('manual_takeover', { contact: contact.key, until: contact.pausedUntil });
    return;
  }

  const contact = db.upsertContact({
    key: ch.contactKey('wa', phone),
    channel: 'wa',
    phone,
    pushName: msg.pushName || undefined,
  });
  await receive(contact, extractWaMessage(msg));
}

export function extractWaMessage(msg) {
  let m = msg?.message || {};
  for (const wrapper of ['viewOnceMessage', 'viewOnceMessageV2', 'ephemeralMessage']) {
    if (m[wrapper]?.message) m = m[wrapper].message;
  }
  const out = { text: '', caption: '', mediaType: null, mediaUrl: null, fileId: null, mimetype: null };
  out.text = m.conversation || m.extendedTextMessage?.text || '';
  if (m.imageMessage) {
    out.mediaType = 'image';
    out.mediaUrl = m.imageMessage.url || null;
    out.mimetype = m.imageMessage.mimetype || 'image/jpeg';
    out.caption = m.imageMessage.caption || '';
  } else if (m.videoMessage) {
    out.mediaType = 'video';
    out.mediaUrl = m.videoMessage.url || null;
    out.mimetype = m.videoMessage.mimetype || 'video/mp4';
    out.caption = m.videoMessage.caption || '';
  } else if (m.audioMessage) {
    out.mediaType = 'audio';
    out.mediaUrl = m.audioMessage.url || null;
    out.mimetype = m.audioMessage.mimetype || 'audio/ogg';
  } else if (m.documentMessage) {
    out.mediaType = 'document';
    out.mediaUrl = m.documentMessage.url || null;
    out.mimetype = m.documentMessage.mimetype || '';
    out.caption = m.documentMessage.caption || '';
  }
  if (!out.text && out.caption) out.text = out.caption;
  return out;
}

async function onConnection(evt) {
  const state = evt?.data?.state || evt?.data?.status || null;
  const prev = db.state.connection?.state;
  db.setState({ connection: { state, at: nowIso() } });
  db.logEvent('connection', { state });
  if (state && state !== prev) {
    const s = String(state).toLowerCase();
    if (s === 'open') await tg.notify('✅ WhatsApp is <b>connected</b>.');
    else if (['close', 'closed', 'disconnect', 'disconnected'].includes(s))
      await tg.notify('⚠️ WhatsApp <b>disconnected</b> — re-scan the QR in the Evolution manager or the dashboard.');
  }
}

async function onQr(evt) {
  const q = evt?.data?.qrcode || evt?.data || null;
  const base64 = q?.base64 || (typeof q === 'string' ? q : null);
  if (!base64) return;
  db.setState({ lastQr: { base64, at: nowIso() } });
  db.logEvent('qrcode', { at: nowIso() });
  await tg.notify('📱 WhatsApp needs a QR re-scan — open the dashboard (QR tab) or the Evolution manager.');
}

export async function handleTelegramContact(msg) {
  if (!settings.telegramInbound?.enabled) {
    return tg.botSend(msg.chat.id, settings.telegramInbound?.disabledText || 'Hi! Please message us on WhatsApp 😊');
  }
  const from = msg.from || {};
  const key = ch.contactKey('tg', from.id);
  const contact = db.upsertContact({
    key,
    channel: 'tg',
    tgId: from.id,
    tgChatId: msg.chat.id,
    tgUsername: from.username || null,
    pushName: from.first_name || from.username || '',
  });

  const input = { text: '', caption: '', mediaType: null, mediaUrl: null, fileId: null, mimetype: null };
  if (msg.text) input.text = msg.text.replace(/^\/start\b/i, 'Hi').trim();
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    input.mediaType = 'image';
    input.fileId = p.file_id;
    input.mimetype = 'image/jpeg';
  } else if (msg.voice) {
    input.mediaType = 'audio';
    input.fileId = msg.voice.file_id;
    input.mimetype = msg.voice.mime_type || 'audio/ogg';
  } else if (msg.video) {
    input.mediaType = 'video';
    input.fileId = msg.video.file_id;
    input.mimetype = msg.video.mime_type || 'video/mp4';
  } else if (msg.document?.mime_type?.startsWith('image/')) {
    input.mediaType = 'image';
    input.fileId = msg.document.file_id;
    input.mimetype = msg.document.mime_type;
  }
  if (!input.text && msg.caption) input.text = msg.caption;
  if (!input.text && !input.mediaType) return;
  await receive(contact, input);
}

export async function receive(contact, input, io = defaultIo) {
  if (input.mediaType === 'image' || input.mediaType === 'video') {
    contact.photos.push({ source: contact.channel, url: input.mediaUrl || null, fileId: input.fileId || null, at: nowIso() });
    save();
    db.logEvent('media', { contact: contact.key, mediaType: input.mediaType, hasUrl: Boolean(input.mediaUrl) });
  }

  let text = input.text || '';
  if (!text && input.mediaType === 'audio') {
    if (!config.llm.transcribe) {
      await sendReply(contact, settings.texts?.transcribeFail || "Sorry, I can't hear voice notes 🙈 Could you type it for me?", io);
      return;
    }
    try {
      const url = input.mediaUrl || (input.fileId ? await tg.fileUrl(input.fileId) : null);
      if (!url) throw new Error('no audio url');
      const bytes = await ch.fetchBytes(url);
      text = await llm.transcribe(bytes, 'voice.ogg', input.mimetype || 'audio/ogg');
    } catch (err) {
      console.error('[flows] transcription failed:', err.message);
      await sendReply(contact, settings.texts?.transcribeFail || "Sorry, I couldn't hear that voice note 🙈 Could you type it for me?", io);
      return;
    }
  }

  if (!text && !input.mediaType) return;
  const content = text || `[${input.mediaType} received]`;
  db.addMessage(contact.key, { role: 'user', content });
  contact.lastInboundAt = nowIso();
  contact.followUpsSent = 0;
  save();
  db.logEvent('inbound', { contact: contact.key, text: String(text).slice(0, 120), mediaType: input.mediaType || null });

  const paused = contact.pausedUntil && new Date(contact.pausedUntil) > new Date();
  if (paused) {
    console.log(`[flows] ${contact.key} paused until ${contact.pausedUntil} (manual takeover) — message stored`);
    return;
  }
  if (contact.stage === 'rejected') return;

  try {
    await route(contact, content, io);
  } catch (err) {
    console.error('[flows] error handling inbound:', err);
    await io.notify(`🚨 Error while replying to <b>${esc(ch.contactLabel(contact))}</b>: <pre>${esc(err.message)}</pre>`);
    try {
      await io.send(contact, settings.texts?.error || 'Sorry, tiny hiccup on my side — please send that again in a moment 🙏');
    } catch {}
  }
}

async function route(contact, text, io) {
  if (!contact.type || contact.stage === 'new') {
    const cls = await classify(contact, text);
    if (cls.type === 'candidate' || cls.type === 'customer') {
      contact.type = cls.type;
      contact.stage = 'screening';
      save();
      await sendReply(contact, cls.reply || greetingFor(cls.type), io);
    } else {
      contact.type = 'unknown';
      contact.stage = 'probing';
      contact.probeCount = 1;
      save();
      await sendReply(contact, cls.reply || 'Hi! Thanks for messaging 😊 Are you looking to book a date, or interested in working with us?', io);
    }
    return;
  }

  if (contact.stage === 'probing') {
    const cls = await classify(contact, text);
    if (cls.type === 'candidate' || cls.type === 'customer') {
      contact.type = cls.type;
      contact.stage = 'screening';
      save();
      await sendReply(contact, cls.reply || greetingFor(cls.type), io);
    } else {
      contact.probeCount = (contact.probeCount || 0) + 1;
      if (contact.probeCount >= 3) {
        contact.stage = 'idle';
        save();
        await sendReply(contact, cls.reply || 'No problem! Message me anytime 😊', io);
        await io.notify(
          `💬 <b>${esc(contact.pushName || ch.contactLabel(contact))}</b> (${esc(ch.contactLabel(contact))}) chatted but never said whether they want to book or work. Last message: "${esc(String(text).slice(0, 200))}"`,
        );
      } else {
        await sendReply(contact, cls.reply || 'Just so I can help best — are you looking to book a date, or to work with us? 😊', io);
      }
    }
    return;
  }

  if (contact.stage === 'screening') return screeningTurn(contact, text, io);

  if (contact.stage === 'awaiting_decision') {
    const r = await supportReply(contact, text, 'The owner is reviewing this application right now — reassure them they will hear back very soon.');
    return sendReply(contact, r, io);
  }

  const note = contact.stage === 'pending_booking' ? 'The owner is confirming their booking request right now — ask them to hang tight.' : null;
  const r = await supportReply(contact, text, note);
  return sendReply(contact, r, io);
}

async function screeningTurn(contact, text, io) {
  const missing = missingFields(contact);
  const sys = buildScreeningPrompt(contact, missing);
  const out = await llm.chatJSON([{ role: 'system', content: sys }, ...historyFor(contact)]);
  if (out.note) {
    contact.notes.push(String(out.note).slice(0, 300));
    if (contact.notes.length > 10) contact.notes = contact.notes.slice(-10);
  }
  mergeExtracted(contact, out.extracted || {});
  save();

  const age = Number(contact.profile.age);
  if (contact.type === 'candidate' && Number.isFinite(age) && age > 0 && age < 18) {
    contact.stage = 'rejected';
    contact.decision = { kind: 'underage', at: nowIso() };
    save();
    await sendReply(contact, settings.texts?.underage || 'Thank you! Unfortunately we can only work with companions 18 and older. All the best! 💜', io);
    await io.notify(`🚫 <b>Auto-rejected (under 18)</b>\n${esc(ch.contactLabel(contact))} said they are ${age}.`);
    return;
  }

  const stillMissing = missingFields(contact);
  if (!stillMissing.length) return finalize(contact, io);

  let reply = String(out.reply || '').trim();
  if (!reply) reply = `Thanks! ${FIELD_QUESTIONS[stillMissing[0]] || 'Tell me a bit more?'}`;
  await sendReply(contact, reply, io);
}

/** Send a reply as the assistant (records it and resets the follow-up counter). */
export async function sendReply(contact, text, io = defaultIo) {
  if (!text) return;
  db.addMessage(contact.key, { role: 'assistant', content: text });
  contact.lastOutboundAt = nowIso();
  contact.followUpsSent = 0;
  save();
  await io.send(contact, text);
}

/* ── escort app: check-ins, panic ─────────────────────────────── */

export async function checkIn(bookingId, status, note, byKey, io = defaultIo) {
  const b = db.getBooking(bookingId);
  if (!b) throw new Error('unknown booking ' + bookingId);
  b.timeline = b.timeline || [];
  b.timeline.push({ at: nowIso(), status, note: note || null, by: byKey || null });
  if (status === 'ended') b.status = 'completed';
  if (status === 'started') b.startedAt = nowIso();
  b.updatedAt = nowIso();
  save();
  db.logEvent('checkin', { booking: b.id, status, by: byKey });
  const label = {
    enroute: '🚗 on her way',
    arrived: '📍 arrived',
    started: '▶️ session started',
    ended: '✅ session ended',
    safe: '💜 checked in safe',
  }[status] || status;
  await io.notify(`${label} — <code>${esc(b.id)}</code> ${esc(b.customerName)} · ${esc(b.date)} ${esc(b.time)}${b.escortKey ? ` · ${esc(b.escortKey)}` : ''}`);
  return b;
}

export async function panic(escortKey, { location, bookingId } = /** @type {{location?:string, bookingId?:string}} */ ({}), io = defaultIo) {
  const c = db.contact(escortKey);
  const b = bookingId
    ? db.getBooking(bookingId)
    : db.bookings().find((x) => x.escortKey === escortKey && ['pending', 'confirmed', 'completed'].includes(x.status));
  const at = nowIso();
  db.state.panics.unshift({
    at,
    escortKey,
    escortName: c?.profile?.name || escortKey,
    bookingId: b?.id || null,
    client: b?.customerName || null,
    clientLabel: b?.customerLabel || null,
    location: location || null,
  });
  if (db.state.panics.length > 100) db.state.panics.length = 100;
  save();
  db.logEvent('panic', { escortKey, bookingId: b?.id || null });
  await io.notify(
    `🚨🚨🚨 <b>PANIC BUTTON</b> 🚨🚨🚨\n${esc(c?.profile?.name || escortKey)} (${esc(escortKey)})` +
      (b ? `\nCurrent date: <b>${esc(b.customerName)}</b> (${esc(b.customerLabel)}) · ${esc(b.date)} ${esc(b.time)}\nWhere: ${esc(b.location)}` : '') +
      (location ? `\n📍 ${esc(location)}` : '') +
      '\nCall her / the supervisor NOW.',
  );
  return db.state.panics[0];
}


