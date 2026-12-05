import { config, settings } from './config.js';
import { db, save } from './db.js';
import * as llm from './llm.js';
import * as tg from './telegram.js';
import * as ch from './channels.js';

/**
 * The AI brain. Channel-agnostic: contacts arrive from WhatsApp (Evolution API
 * webhook) or Telegram (bot chat); everything else — classification, screening,
 * date proposals, decisions, support chat — happens here.
 *
 * Stages a contact moves through:
 *   new → probing → screening → awaiting_decision → active | rejected   (candidates)
 *   new → probing → screening → pending_booking → booked                (customers)
 */

const FIELD_QUESTIONS = {
  name: "What's your name?",
  age: 'How old are you?',
  city: 'Which city or suburb are you in?',
  availability: 'When are you usually available?',
  photos: 'Please send 2 recent photos 📸',
  date: 'Which day did you have in mind?',
  time: 'What time suits you?',
  duration: 'How long are you thinking?',
  location: 'Where would you like to meet?',
  companion: 'Any companion preference?',
  budget: 'What budget did you have in mind?',
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function nowIso() {
  return new Date().toISOString();
}
function todayStr() {
  return new Intl.DateTimeFormat('en-ZA', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: settings.agency?.timezone || 'Africa/Johannesburg',
  }).format(new Date());
}

/* ─────────────────────── WhatsApp inbound ─────────────────────── */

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

function extractWaMessage(msg) {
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

/* ─────────────────────── Telegram inbound ────────────────────── */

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

/* ─────────────────────── shared core ──────────────────────────── */

export async function receive(contact, input) {
  if ((input.mediaType === 'image' || input.mediaType === 'video')) {
    contact.photos.push({ source: contact.channel, url: input.mediaUrl || null, fileId: input.fileId || null, at: nowIso() });
    save();
    db.logEvent('media', { contact: contact.key, mediaType: input.mediaType, hasUrl: Boolean(input.mediaUrl) });
  }

  let text = input.text || '';
  if (!text && input.mediaType === 'audio') {
    if (!config.llm.transcribe) {
      await sendReply(contact, settings.texts?.transcribeFail || 'Sorry, I can\'t hear voice notes 🙈 Could you type it for me?');
      return;
    }
    try {
      const url = input.mediaUrl || (input.fileId ? await tg.fileUrl(input.fileId) : null);
      if (!url) throw new Error('no audio url');
      const bytes = await ch.fetchBytes(url);
      text = await llm.transcribe(bytes, 'voice.ogg', input.mimetype || 'audio/ogg');
    } catch (err) {
      console.error('[flows] transcription failed:', err.message);
      await sendReply(contact, settings.texts?.transcribeFail || 'Sorry, I couldn\'t hear that voice note 🙈 Could you type it for me?');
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
    await route(contact, content);
  } catch (err) {
    console.error('[flows] error handling inbound:', err);
    await tg.notify(`🚨 Error while replying to <b>${esc(ch.contactLabel(contact))}</b>: <pre>${esc(err.message)}</pre>`);
    try {
      await ch.send(contact, settings.texts?.error || 'Sorry, tiny hiccup on my side — please send that again in a moment 🙏');
    } catch {}
  }
}

async function route(contact, text) {
  if (!contact.type || contact.stage === 'new') {
    const cls = await classify(contact, text);
    if (cls.type === 'candidate' || cls.type === 'customer') {
      contact.type = cls.type;
      contact.stage = 'screening';
      save();
      await sendReply(contact, cls.reply || greetingFor(cls.type));
    } else {
      contact.type = 'unknown';
      contact.stage = 'probing';
      contact.probeCount = 1;
      save();
      await sendReply(contact, cls.reply || 'Hi! Thanks for messaging 😊 Are you looking to book a date, or interested in working with us?');
    }
    return;
  }

  if (contact.stage === 'probing') {
    const cls = await classify(contact, text);
    if (cls.type === 'candidate' || cls.type === 'customer') {
      contact.type = cls.type;
      contact.stage = 'screening';
      save();
      await sendReply(contact, cls.reply || greetingFor(cls.type));
    } else {
      contact.probeCount = (contact.probeCount || 0) + 1;
      if (contact.probeCount >= 3) {
        contact.stage = 'idle';
        save();
        await sendReply(contact, cls.reply || 'No problem! Message me anytime 😊');
        await tg.notify(
          `💬 <b>${esc(contact.pushName || ch.contactLabel(contact))}</b> (${esc(ch.contactLabel(contact))}) chatted but never said whether they want to book or work. Last message: "${esc(String(text).slice(0, 200))}"`,
        );
      } else {
        await sendReply(contact, cls.reply || 'Just so I can help best — are you looking to book a date, or to work with us? 😊');
      }
    }
    return;
  }

  if (contact.stage === 'screening') return screeningTurn(contact, text);

  if (contact.stage === 'awaiting_decision') {
    const r = await supportReply(contact, text, 'The owner is reviewing this application right now — reassure them they will hear back very soon.');
    return sendReply(contact, r);
  }

  // active / pending_booking / booked / idle → support chat
  const note =
    contact.stage === 'pending_booking'
      ? 'The owner is confirming their booking request right now — ask them to hang tight.'
      : null;
  const r = await supportReply(contact, text, note);
  return sendReply(contact, r);
}

function greetingFor(type) {
  return type === 'candidate'
    ? "Hi! Lovely to meet you 💜 Are you keen to join us as a companion? What's your name?"
    : 'Hi there 😊 I can help arrange that. What name should I use for you?';
}

/* ─────────────────────── classification ─────────────────────── */

async function classify(contact, text) {
  const sys = `You are the friendly receptionist AI for a companionship agency. TASK: CLASSIFY the person messaging and write one short chat reply.
Reply with STRICT JSON only: {"type": "candidate" | "customer" | "unknown", "reply": "<1-3 short sentences>"}
- candidate = wants to WORK as a companion/escort for the agency
- customer = wants to BOOK a date with a companion
- unknown = cannot tell yet; the reply asks what they are after
Today is ${todayStr()}.`;
  const out = await llm.chatJSON([{ role: 'system', content: sys }, { role: 'user', content: String(text).slice(0, 1000) }]);
  const type = ['candidate', 'customer', 'unknown'].includes(out.type) ? out.type : 'unknown';
  return { type, reply: String(out.reply || '') };
}

/* ─────────────────────── screening ───────────────────────────── */

export function missingFields(contact) {
  const conf = contact.type === 'candidate' ? settings.candidate : settings.customer;
  if (!conf) return [];
  const missing = (conf.requiredFields || []).filter((f) => {
    const v = contact.profile?.[f];
    return v === undefined || v === null || v === '';
  });
  if (contact.type === 'candidate' && (contact.photos || []).length < (conf.minPhotos || 0)) missing.push('photos');
  return missing;
}

function buildScreeningPrompt(contact, missing) {
  const a = settings.agency || {};
  const p = settings.persona || {};
  const isCand = contact.type === 'candidate';
  const conf = isCand ? settings.candidate : settings.customer;
  const rules = (settings.rules || []).map((r) => '- ' + r).join('\n');
  const needed = missing.join(', ') || 'none';
  const collectHint = isCand
    ? `Collect: full name, age (18+ only), city/suburb, at least ${conf?.minPhotos || 2} recent photos (they send them in the chat), availability (days/hours), experience, and what they're comfortable with.`
    : `Collect: their name, preferred companion or type of companion, the date, the time, the duration, the meeting location (their place / hotel / venue), and budget.`;
  return `You are ${p.name || 'Alex'}, the receptionist for ${a.name || 'our agency'}, a companionship agency in ${a.city || 'the city'}.
${p.style || 'Warm, flirty but classy. Very short WhatsApp-style messages.'}

TASK: SCREEN
TYPE: ${contact.type}
STILL NEEDED: ${needed}

Today is ${todayStr()}.
Working hours: ${a.workingHours || 'not set'}. Rates: ${a.rates || 'on request'}.

${collectHint}

Rules:
${rules}

Known about them so far (JSON): ${JSON.stringify(contact.profile || {})}

Reply with STRICT JSON only:
{"reply": "<the message to send them now: 1-3 short sentences, naturally asks for the first STILL NEEDED item — never a form>", "extracted": {"name": null, "age": null, "city": null, "availability": null, "experience": null, "services": null, "date": null, "time": null, "duration": null, "location": null, "companion": null, "budget": null, "preferences": null}, "note": "<one line for the owner>"}
- "extracted": ONLY fields you learned from their LATEST message (null for the rest).
- When STILL NEEDED becomes "none": reply with a warm thank-you saying the team will confirm shortly.
- "note": short internal note about this person (English, owner-only).`;
}

function historyFor(contact, n = 12) {
  return (contact.conversation || []).slice(-n).map((m) => {
    if (m.role === 'owner') return { role: 'assistant', content: '(the owner replied manually): ' + m.content };
    return { role: m.role, content: m.content };
  });
}

function mergeExtracted(contact, extracted = {}) {
  contact.profile = contact.profile || {};
  for (const [k, v] of Object.entries(extracted)) {
    if (v === null || v === undefined || v === '' || k === 'photos') continue;
    if (k === 'age') {
      const n = parseInt(String(v).replace(/\D/g, ''), 10);
      if (Number.isFinite(n)) contact.profile.age = n;
      continue;
    }
    contact.profile[k] = typeof v === 'string' ? v.trim().slice(0, 500) : v;
  }
}

async function screeningTurn(contact, text) {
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
    await sendReply(contact, settings.texts?.underage || 'Thank you! Unfortunately we can only work with companions 18 and older. All the best! 💜');
    await tg.notify(`🚫 <b>Auto-rejected (under 18)</b>\n${esc(ch.contactLabel(contact))} said they are ${age}.`);
    return;
  }

  const stillMissing = missingFields(contact);
  if (!stillMissing.length) return finalize(contact);

  let reply = String(out.reply || '').trim();
  if (!reply) reply = `Thanks! ${FIELD_QUESTIONS[stillMissing[0]] || 'Tell me a bit more?'}`;
  await sendReply(contact, reply);
}

/* ─────────────────────── finalize + decisions ────────────────── */

async function finalize(contact) {
  if (contact.type === 'candidate') return finalizeCandidate(contact);
  if (contact.type === 'customer') return finalizeCustomer(contact);
}

async function finalizeCandidate(contact) {
  contact.stage = 'awaiting_decision';
  save();
  const p = contact.profile || {};
  const latestNote = contact.notes?.length ? contact.notes[contact.notes.length - 1] : '';
  const lines = [
    '🆕 <b>New candidate for review</b>',
    `Name: <b>${esc(p.name || contact.pushName || '?')}</b>`,
    `Age: <b>${esc(p.age ?? '?')}</b> · City: ${esc(p.city || '?')}`,
    `Availability: ${esc(p.availability || '?')}`,
    `Experience: ${esc(p.experience || 'not mentioned')}`,
    `Comfortable with: ${esc(p.services || 'not mentioned')}`,
    `Channel: ${contact.channel === 'wa' ? 'WhatsApp' : 'Telegram'} · ${esc(ch.contactLabel(contact))}${contact.pushName ? ` (${esc(contact.pushName)})` : ''}`,
    `Photos: ${contact.photos.length}`,
  ];
  if (latestNote) lines.push(`Note: ${esc(latestNote)}`);
  const btns = tg.keyboard([[['✅ Approve', `cand:ok:${contact.key}`], ['❌ Reject', `cand:no:${contact.key}`]]]);
  await tg.notify(lines.join('\n'), btns);
  for (const photo of contact.photos.slice(0, 4)) {
    await tg.sendPhotoTo(tg.notifyChat(), photo, `${p.name || contact.pushName || 'candidate'} — photo`);
  }
  if (contact.photos.length > 4) await tg.notify(`…and ${contact.photos.length - 4} more photo(s) in the dashboard.`);
  if (settings.autoApprove?.candidates) return decideContact(contact.key, 'approve', 'auto (settings)');
}

async function finalizeCustomer(contact) {
  const p = contact.profile || {};
  const conflicts = findConflicts(p);
  contact.stage = 'pending_booking';
  save();
  const id = 'b_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const escort = findEscortByName(p.companion || p.preferences || '');
  const booking = db.addBooking({
    id,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    channel: contact.channel,
    customerKey: contact.key,
    customerName: p.name || contact.pushName || '?',
    customerLabel: ch.contactLabel(contact),
    customerPhone: contact.phone || null,
    customerChatId: contact.tgChatId || null,
    companion: p.companion || p.preferences || 'any',
    escortKey: escort?.key || null,
    date: p.date || '?',
    time: p.time || '?',
    duration: p.duration || '?',
    location: p.location || '?',
    budget: p.budget || '',
    amount: parseAmount(p.budget),
    status: 'pending',
    remindedAt: null,
    timeline: [],
    review: null,
    clientReview: null,
    deposit: { required: Boolean(settings.deposits?.enabled), receivedAt: null },
  });
  const lines = [
    `📅 <b>Booking request</b> <code>${booking.id}</code>`,
    `Customer: <b>${esc(booking.customerName)}</b> · ${esc(booking.customerLabel)}${contact.verified ? ' · ✅ verified' : ''}`,
    `Companion: ${esc(booking.companion)}${escort ? ` (<code>${esc(escort.key)}</code>)` : ' (no roster match — assign in the dashboard)'}`,
    `When: <b>${esc(booking.date)} ${esc(booking.time)}</b> · Duration: ${esc(booking.duration)}`,
    `Where: ${esc(booking.location)}${booking.budget ? ` · Budget: ${esc(booking.budget)}` : ''}`,
  ];
  if (contact.verified?.status !== 'verified' && settings.verification?.clients)
    lines.push('🔍 Client not video-verified yet — verify before confirming (dashboard/roster button).');
  if (conflicts.timeOff) lines.push(`🌴 ${esc(conflicts.timeOff)} is on time-off that day.`);
  if (conflicts.direct.length)
    lines.push(`⚠️ Conflict: ${esc(booking.companion)} is already booked ${conflicts.direct.map((b) => `${esc(b.date)} ${esc(b.time)}`).join('; ')}`);
  else if (conflicts.sameDayCount) lines.push(`ℹ️ ${conflicts.sameDayCount} other confirmed date(s) on that day.`);
  if (settings.deposits?.enabled) lines.push(`💸 Deposit required: ${settings.deposits?.note || '50% before confirmation'}`);
  await ch.send(
    contact,
    "Perfect — I've sent that through to confirm 😊 " +
      (settings.deposits?.enabled
        ? (settings.texts?.depositAsk || 'A small deposit locks it in — the team will send you the payment details.') +
          ' Give me a few minutes!'
        : 'Give me a few minutes and I\'ll lock it in for you!'),
  );
  await tg.notify(lines.join('\n'), tg.keyboard([[['✅ Confirm', `book:ok:${booking.id}`], ['❌ Decline', `book:no:${booking.id}`]]]));
  if (settings.autoApprove?.bookings) return decideBooking(booking.id, 'confirm', 'auto (settings)');
}

/** Match a requested companion name against approved roster escorts. */
function findEscortByName(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n || n === 'any') return null;
  return (
    db.contacts().find((c) => c.rosterActive && String(c.profile?.name || '').toLowerCase() === n) ||
    db.contacts().find((c) => c.rosterActive && (String(c.profile?.name || '').toLowerCase().includes(n) || n.includes(String(c.profile?.name || '').toLowerCase()))) ||
    null
  );
}

/** "R1500" / "1500 rand" → 1500 */
export function parseAmount(str) {
  const m = /(\d[\d\s,.]*)/.exec(String(str || ''));
  if (!m) return null;
  const n = Number(m[1].replace(/[\s,]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Weekday names covered by a time-off range (fuzzy-date friendly). */
function timeOffWeekdays(escort) {
  const names = new Set();
  for (const t of escort?.timeOff || []) {
    const from = Date.parse(t.from);
    const to = Date.parse(t.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    for (let d = new Date(Math.min(from, to)); d <= new Date(Math.max(from, to)); d.setDate(d.getDate() + 1)) {
      names.add(new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(d).toLowerCase());
      if (names.size > 20) break;
    }
  }
  return names;
}

function findConflicts(p) {
  const date = String(p.date || '').toLowerCase();
  const sameDay = db.bookings({ status: 'confirmed' }).filter((b) => date && String(b.date).toLowerCase() === date);
  const pc = String(p.companion || p.preferences || '').toLowerCase();
  const escort = findEscortByName(p.companion || p.preferences || '');
  let timeOff = null;
  if (escort) {
    const days = timeOffWeekdays(escort);
    for (const d of days) if (date.includes(d)) timeOff = escort.profile?.name || escort.key;
  }
  const direct = sameDay.filter((b) => {
    const bc = String(b.companion || '').toLowerCase();
    return bc && pc && pc !== 'any' && (bc.includes(pc) || pc.includes(bc));
  });
  return { direct, sameDayCount: sameDay.length, timeOff };
}

export async function decideContact(key, decision, by = 'owner') {
  const c = db.contact(key);
  if (!c) throw new Error('unknown contact ' + key);
  if (decision === 'approve') {
    c.stage = 'active';
    c.rosterActive = true;
    c.decision = { kind: 'approved', at: nowIso(), by };
    if (settings.verification?.escorts && c.verified?.status !== 'verified') {
      c.verified = { status: 'pending', at: nowIso() };
    }
    save();
    await ch.send(c, settings.texts?.candidateApproved || "Great news — you're approved! 💜 You're on our roster now.");
    // Telegram creators also get an in-chat Mini App button for Velvet Studio
    if (c.channel === 'tg' && config.miniAppUrl) {
      const base = config.miniAppUrl.replace(/\/app$/, '');
      await tg.sendWithAppButton(c.tgChatId, '💜 Your Velvet Studio app', `${base}/girl`);
    }
    await tg.notify(`✅ Candidate <b>${esc(c.profile?.name || ch.contactLabel(c))}</b> approved — welcomed on ${c.channel === 'wa' ? 'WhatsApp' : 'Telegram'}.`);
  } else if (decision === 'reject') {
    c.stage = 'rejected';
    c.rosterActive = false;
    c.decision = { kind: 'rejected', at: nowIso(), by };
    save();
    await ch.send(c, settings.texts?.candidateRejected || "Thank you so much for your interest! Unfortunately we can't take you on right now.");
    await tg.notify(`❌ Candidate <b>${esc(c.profile?.name || ch.contactLabel(c))}</b> rejected — polite goodbye sent.`);
  } else {
    throw new Error('decision must be approve|reject');
  }
}

export async function decideBooking(id, decision, by = 'owner') {
  const b = db.getBooking(id);
  if (!b) throw new Error('unknown booking ' + id);
  if (decision === 'confirm') {
    b.status = 'confirmed';
    b.confirmedAt = nowIso();
    b.confirmedBy = by;
    b.updatedAt = nowIso();
    save();
    const contact = db.contact(b.customerKey);
    if (contact) {
      contact.stage = 'booked';
      save();
    }
    const text = (settings.texts?.bookingConfirmed || 'Your date is confirmed! 💜\n{date} at {time}')
      .replaceAll('{date}', b.date)
      .replaceAll('{time}', b.time)
      .replaceAll('{duration}', b.duration)
      .replaceAll('{location}', b.location);
    await sendToBookingCustomer(b, text);
    // notify the escort too — she gets the date + app link
    const escort = b.escortKey ? db.contact(b.escortKey) : findEscortByName(b.companion);
    if (escort) {
      const appUrl = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '/girl') : `http://localhost:${config.port}/girl`;
      const notice = (settings.texts?.escortBookingNotice || 'Hi {name}! New date for you 💜 {date} at {time} · {duration} · Client: {client} · Where: {location}')
        .replaceAll('{name}', escort.profile?.name || '')
        .replaceAll('{date}', b.date)
        .replaceAll('{time}', b.time)
        .replaceAll('{duration}', b.duration)
        .replaceAll('{client}', b.customerName)
        .replaceAll('{location}', b.location)
        .replaceAll('{appUrl}', appUrl);
      try {
        await ch.send(escort, notice + `\nOpen your app to track this date: ${appUrl}`);
      } catch (err) {
        console.error('[flows] escort notify failed:', err.message);
      }
    }
    await tg.notify(`✅ Booking <b>${esc(b.id)}</b> confirmed — customer notified (${esc(b.customerLabel)}).`);
  } else if (decision === 'decline') {
    b.status = 'declined';
    b.declinedAt = nowIso();
    b.updatedAt = nowIso();
    save();
    const contact = db.contact(b.customerKey);
    if (contact) {
      contact.stage = 'screening';
      for (const k of ['date', 'time', 'duration', 'location']) delete contact.profile[k];
      save();
    }
    await sendToBookingCustomer(b, settings.texts?.bookingDeclined || "So sorry — that slot doesn't work on our side 😔 Would you like me to check another day or time?");
    await tg.notify(`❌ Booking <b>${esc(b.id)}</b> declined — customer asked for an alternative.`);
  } else {
    throw new Error('decision must be confirm|decline');
  }
}

async function sendToBookingCustomer(b, text) {
  const contact = db.contact(b.customerKey) || { channel: b.channel, phone: b.customerPhone, tgChatId: b.customerChatId };
  try {
    await ch.send(contact, text);
  } catch (err) {
    console.error('[flows] booking notify to customer failed:', err.message);
  }
}

/* ─────────────────────── support chat ───────────────────────── */

function rosterSummary() {
  return db.contacts()
    .filter((c) => c.rosterActive && c.stage === 'active' && c.profile?.name)
    .map((c) => `${c.profile.name} (${c.profile.city || '?'}, ${c.profile.availability || '?'})`)
    .join('; ');
}

async function supportReply(contact, text, extraNote) {
  const a = settings.agency || {};
  const sys = `You are ${settings.persona?.name || 'Alex'}, the receptionist for ${a.name || 'our agency'}, a companionship agency in ${a.city || 'the city'}. ${settings.persona?.style || ''}
TASK: SUPPORT
The person you are chatting with: ${contact.profile?.name || contact.pushName || 'a contact'} (${contact.type || 'unknown'}, stage: ${contact.stage}).
${extraNote || ''}
Agency info — hours: ${a.workingHours || 'not set'}; rates: ${a.rates || 'on request'}.
Roster (approved companions): ${rosterSummary() || 'ask the owner to check availability'}
Rules:
${(settings.rules || []).map((r) => '- ' + r).join('\n')}
Keep it short and warm. Never invent prices or promise a specific companion unless the roster names them.
Today is ${todayStr()}.`;
  return llm.chatText([{ role: 'system', content: sys }, ...historyFor(contact)]);
}

/* ─────────────────────── replies & sends ────────────────────── */

export async function sendReply(contact, text) {
  if (!text) return;
  db.addMessage(contact.key, { role: 'assistant', content: text });
  contact.lastOutboundAt = nowIso();
  contact.followUpsSent = 0;
  save();
  await ch.send(contact, text);
}

/* ─────────────────────── control room ────────────────────────── */

export async function handleCallback(data) {
  const [scope, action, id] = String(data).split(':');
  if (scope === 'cand') {
    await decideContact(id, action === 'ok' ? 'approve' : 'reject', 'telegram');
    return action === 'ok' ? 'Approved ✅' : 'Rejected ❌';
  }
  if (scope === 'book') {
    await decideBooking(id, action === 'ok' ? 'confirm' : 'decline', 'telegram');
    return action === 'ok' ? 'Booking confirmed ✅' : 'Booking declined ❌';
  }
  if (scope === 'ver') {
    const c = db.contact(id);
    if (!c) throw new Error('unknown contact ' + id);
    c.verified = { status: 'verified', at: nowIso(), by: 'telegram' };
    save();
    try {
      await ch.send(c, "You're video-verified ✅ Thank you!");
    } catch {}
    return 'Verified ✅';
  }
  throw new Error('unknown callback ' + data);
}

/* ── escort app: check-ins, panic ─────────────────────────────── */

export async function checkIn(bookingId, status, note, byKey) {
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
  await tg.notify(`${label} — <code>${esc(b.id)}</code> ${esc(b.customerName)} · ${esc(b.date)} ${esc(b.time)}${b.escortKey ? ` · ${esc(b.escortKey)}` : ''}`);
  return b;
}

export async function panic(escortKey, { location, bookingId } = {}) {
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
  await tg.notify(
    `🚨🚨🚨 <b>PANIC BUTTON</b> 🚨🚨🚨\n${esc(c?.profile?.name || escortKey)} (${esc(escortKey)})` +
      (b ? `\nCurrent date: <b>${esc(b.customerName)}</b> (${esc(b.customerLabel)}) · ${esc(b.date)} ${esc(b.time)}\nWhere: ${esc(b.location)}` : '') +
      (location ? `\n📍 ${esc(location)}` : '') +
      '\nCall her / the supervisor NOW.',
  );
  return db.state.panics[0];
}

export async function handleCommand(cmd, msg) {
  const help = [
    '🤖 <b>Velvet House — control room</b>',
    '/pending — candidates &amp; bookings waiting on you',
    '/bookings — all bookings',
    '/roster — approved companions',
    '/contacts — recent contacts',
    '/links — app links (/links qr for scannable QR codes)',
    '/help — this list',
  ].join('\n');
  switch (cmd) {
    case 'start': {
      const token = db.state.meta?.appToken || '(run npm start first)';
      let opts = { parse_mode: 'HTML' };
      const base = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '') : `http://localhost:${config.port}`;
      if (config.miniAppUrl) {
        opts = {
          parse_mode: 'HTML',
          ...tg.webAppButtons([
            ['📱 Dashboard', `${base}/app`],
            ['💜 Velvet Studio (creator app)', `${base}/girl`],
            ['👥 Velvet (client app)', `${base}/client`],
          ]),
        };
      }
      return tg.sendMessage(
        msg.chat.id,
        `Your chat id: <code>${msg.chat.id}</code>\nDashboard: <code>http://localhost:${config.port}/app</code> (token: <code>${token}</code>)\n\n${help}`,
        opts,
      );
    }
    case 'links': {
      const base = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '') : `http://localhost:${config.port}`;
      const urls = [
        ['Dashboard (owner)', `${base}/app`],
        ['Velvet Studio (creator app)', `${base}/girl`],
        ['Velvet (client app)', `${base}/client`],
      ];
      if (/\bqr\b/i.test(msg.text || '')) {
        const QRCode = (await import('qrcode')).default;
        for (const [name, url] of urls) {
          const buf = await QRCode.toBuffer(url, {
            width: 512,
            margin: 2,
            color: { dark: '#2a1f31', light: '#ffffff' },
          });
          await tg.sendPhotoBuffer(msg.chat.id, buf, `${name}\n${url}`);
        }
        return;
      }
      return tg.sendMessage(
        msg.chat.id,
        urls.map(([n, u]) => `${n}:\n${u}`).join('\n\n') + '\n\nTip: <code>/links qr</code> sends scannable QR codes.',
        { parse_mode: 'HTML' },
      );
    }
    case 'help':
      return tg.sendMessage(msg.chat.id, help, { parse_mode: 'HTML' });
    case 'pending': {
      const { candidates, bookings } = pendingData();
      const parts = [];
      parts.push(
        candidates.length
          ? `<b>🆕 Candidates (${candidates.length})</b>\n` +
              candidates
                .map((c) => `• <b>${esc(c.profile?.name || '?')}</b> (${esc(c.profile?.age ?? '?')}, ${esc(c.profile?.city || '?')}) — ${esc(ch.contactLabel(c))}`)
                .join('\n')
          : 'No candidates waiting.',
      );
      parts.push(
        bookings.length
          ? `<b>📅 Bookings (${bookings.length})</b>\n` +
              bookings.map((b) => `• <code>${esc(b.id)}</code> ${esc(b.customerName)} — ${esc(b.date)} ${esc(b.time)} (${esc(b.companion)})`).join('\n')
          : 'No bookings waiting.',
      );
      return tg.sendMessage(msg.chat.id, parts.join('\n\n'), { parse_mode: 'HTML' });
    }
    case 'bookings': {
      const all = db.bookings().slice(0, 20);
      if (!all.length) return tg.sendMessage(msg.chat.id, 'No bookings yet.');
      return tg.sendMessage(
        msg.chat.id,
        all
          .map((b) => `${b.status === 'confirmed' ? '✅' : b.status === 'pending' ? '⏳' : '❌'} <code>${esc(b.id)}</code> ${esc(b.customerName)} — ${esc(b.date)} ${esc(b.time)} · ${esc(b.companion)} · ${esc(b.location)}`)
          .join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    case 'roster': {
      const roster = db.contacts().filter((c) => c.rosterActive && c.stage === 'active');
      if (!roster.length) return tg.sendMessage(msg.chat.id, 'Roster is empty — approve a candidate first.');
      return tg.sendMessage(
        msg.chat.id,
        roster.map((c) => `💜 <b>${esc(c.profile?.name || '?')}</b> (${esc(c.profile?.city || '?')}) · ${esc(c.profile?.availability || '?')} · ${esc(ch.contactLabel(c))}`).join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    case 'contacts': {
      const recent = [...db.contacts()].sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))).slice(0, 10);
      if (!recent.length) return tg.sendMessage(msg.chat.id, 'No contacts yet.');
      return tg.sendMessage(
        msg.chat.id,
        recent.map((c) => `• <b>${esc(c.profile?.name || c.pushName || '?')}</b> ${c.type || '?'} / ${c.stage} · ${esc(ch.contactLabel(c))}`).join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    default:
      return tg.sendMessage(msg.chat.id, 'Unknown command.\n\n' + help, { parse_mode: 'HTML' });
  }
}

/* ─────────────────────── data for API/dashboard ─────────────── */

export function pendingData() {
  return {
    candidates: db.contacts().filter((c) => c.stage === 'awaiting_decision'),
    bookings: db.bookings({ status: 'pending' }),
  };
}

export async function serializeContact(c) {
  const photos = await Promise.all(
    (c.photos || []).map(async (p) => ({ url: await ch.photoHttpUrl(p), at: p.at })),
  );
  return {
    key: c.key,
    channel: c.channel,
    label: ch.contactLabel(c),
    pushName: c.pushName,
    type: c.type,
    stage: c.stage,
    profile: c.profile || {},
    photos,
    createdAt: c.createdAt,
    lastInboundAt: c.lastInboundAt,
    lastOutboundAt: c.lastOutboundAt,
    notes: c.notes || [],
    decision: c.decision,
    rosterActive: c.rosterActive,
    membership: c.membership || { tier: 'payg', paidUntil: null, history: [] },
    verified: c.verified || null,
    timeOff: c.timeOff || [],
    conversation: (c.conversation || []).slice(-50),
  };
}

export function serializeBooking(b) {
  const client = db.contact(b.customerKey);
  return {
    ...b,
    clientVerified: client?.verified?.status === 'verified' || null,
  };
}
