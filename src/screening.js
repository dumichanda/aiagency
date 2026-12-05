/**
 * Screening: classification, intake prompts, field extraction, conflicts.
 * Pure-ish module — talks to the LLM, never to WhatsApp/Telegram directly.
 */
import { settings } from './config.js';
import { db, save } from './db.js';
import * as llm from './llm.js';
import { esc, todayStr } from './util.js';

export const FIELD_QUESTIONS = {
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

export function greetingFor(type) {
  return type === 'candidate'
    ? "Hi! Lovely to meet you 💜 Are you keen to join us as a companion? What's your name?"
    : 'Hi there 😊 I can help arrange that. What name should I use for you?';
}

/** Required intake fields still missing for this contact (plus the photo gate). */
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

export async function classify(contact, text) {
  const sys = `You are the friendly receptionist AI for a companionship agency. TASK: CLASSIFY the person messaging and write one short chat reply.
Reply with STRICT JSON only: {"type": "candidate" | "customer" | "unknown", "reply": "<1-3 short sentences>"}
- candidate = wants to WORK as a companion/escort for the agency
- customer = wants to BOOK a date with a companion
- unknown = cannot tell yet; the reply asks what they are after
Today is ${todayStr(settings.agency?.timezone)}.`;
  const out = await llm.chatJSON([{ role: 'system', content: sys }, { role: 'user', content: String(text).slice(0, 1000) }]);
  const type = ['candidate', 'customer', 'unknown'].includes(out.type) ? out.type : 'unknown';
  return { type, reply: String(out.reply || '') };
}

export function historyFor(contact, n = 12) {
  return (contact.conversation || []).slice(-n).map((m) => {
    if (m.role === 'owner') return { role: 'assistant', content: '(the owner replied manually): ' + m.content };
    return { role: m.role, content: m.content };
  });
}

export function mergeExtracted(contact, extracted = {}) {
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

export function buildScreeningPrompt(contact, missing) {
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

Today is ${todayStr(a.timezone)}.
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

export function rosterSummary() {
  return db.contacts()
    .filter((c) => c.rosterActive && c.stage === 'active' && c.profile?.name)
    .map((c) => `${c.profile.name} (${c.profile.city || '?'}, ${c.profile.availability || '?'})`)
    .join('; ');
}

export async function supportReply(contact, text, extraNote) {
  const a = settings.agency || {};
  const sys = `You are ${settings.persona?.name || 'Alex'}, the receptionist for ${a.name || 'our agency'}, a companionship agency in ${a.city || 'the city'}. ${settings.persona?.style || ''}
TASK: SUPPORT
The person you are chatting with: ${esc(contact.profile?.name || contact.pushName || 'a contact')} (${contact.type || 'unknown'}, stage: ${contact.stage}).
${extraNote || ''}
Agency info — hours: ${a.workingHours || 'not set'}; rates: ${a.rates || 'on request'}.
Roster (approved companions): ${rosterSummary() || 'ask the owner to check availability'}
Rules:
${(settings.rules || []).map((r) => '- ' + r).join('\n')}
Keep it short and warm. Never invent prices or promise a specific companion unless the roster names them.
Today is ${todayStr(a.timezone)}.`;
  return llm.chatText([{ role: 'system', content: sys }, ...historyFor(contact)]);
}

/** Match a requested companion name against approved roster escorts. */
export function findEscortByName(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n || n === 'any') return null;
  return (
    db.contacts().find((c) => c.rosterActive && String(c.profile?.name || '').toLowerCase() === n) ||
    db.contacts().find(
      (c) =>
        c.rosterActive &&
        (String(c.profile?.name || '').toLowerCase().includes(n) || n.includes(String(c.profile?.name || '').toLowerCase())),
    ) ||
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
export function timeOffWeekdays(escort) {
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

/** Booking conflicts: same-day bookings, same-companion overlaps, time-off. */
export function findConflicts(p) {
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
