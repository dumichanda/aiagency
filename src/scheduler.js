import { settings } from './config.js';
import { db, save } from './db.js';
import { notify } from './telegram.js';
import { sendReply } from './flows.js';

/**
 * Background jobs (one tick per minute):
 *  - daily summary to Telegram at settings.dailySummaryTime
 *  - "date is today" reminders for confirmed bookings (fuzzy-date heuristic)
 *  - one polite follow-up when a screening chat goes quiet for followUpHours
 */

let timer = null;

export function start() {
  timer = setInterval(tick, 60_000);
  console.log('[scheduler] started (tick every 60s)');
}

export function stop() {
  if (timer) clearInterval(timer);
}

async function tick() {
  try {
    await dailySummary();
    await todayReminders();
    await followUps();
  } catch (err) {
    console.error('[scheduler]', err.message);
  }
}

function nowParts() {
  const tz = settings.agency?.timezone || 'Africa/Johannesburg';
  const now = new Date();
  return {
    hhmm: new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(now),
    today: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now),
    weekday: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(now),
  };
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function dateLooksLikeToday(dateStr, p) {
  const s = String(dateStr || '').toLowerCase();
  if (!s) return false;
  if (/\b(today|tonight|this evening)\b/.test(s)) return true;
  if (s.includes(p.weekday.toLowerCase())) return true;
  if (s.includes(p.today)) return true;
  return false;
}

async function todayReminders() {
  const p = nowParts();
  for (const b of db.bookings({ status: 'confirmed' })) {
    if (b.remindedAt) continue;
    if (dateLooksLikeToday(b.date, p)) {
      b.remindedAt = new Date().toISOString();
      save();
      await notify(
        `⏰ <b>Date today</b> — ${esc(b.date)} ${esc(b.time)} (${esc(b.duration)})\n` +
          `Customer: ${esc(b.customerName)} (${esc(b.customerLabel)})\n` +
          `Companion: ${esc(b.companion)} · Where: ${esc(b.location)}`,
      );
    }
  }
}

async function dailySummary() {
  const t = settings.dailySummaryTime;
  if (!t) return;
  const p = nowParts();
  if (p.hhmm !== t || db.state.scheduler.lastDailySummary === p.today) return;
  db.state.scheduler.lastDailySummary = p.today;
  save();
  const candidates = db.contacts().filter((c) => c.stage === 'awaiting_decision').length;
  const pending = db.bookings({ status: 'pending' }).length;
  const todays = db.bookings({ status: 'confirmed' }).filter((b) => dateLooksLikeToday(b.date, p));
  await notify(
    `📊 <b>Daily summary</b>\nWaiting on you: ${candidates} candidate(s), ${pending} booking(s)\n` +
      `Dates today: ${todays.length}` +
      (todays.length ? '\n' + todays.map((b) => `• ${esc(b.time)} ${esc(b.customerName)} — ${esc(b.companion)}`).join('\n') : ''),
  );
}

async function followUps() {
  const hours = Number(settings.followUpHours || 0);
  if (!hours) return;
  const cutoff = Date.now() - hours * 3600_000;
  for (const c of db.contacts()) {
    if (c.stage !== 'screening' || c.followUpsSent > 0) continue;
    const lastIn = c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0;
    const lastOut = c.lastOutboundAt ? Date.parse(c.lastOutboundAt) : 0;
    if (lastOut <= lastIn || lastOut === 0) continue; // only nudge when OUR last question is unanswered
    if (lastOut >= cutoff) continue; // not quiet for long enough yet
    await sendReply(c, settings.texts?.followUp || 'Hi! Just checking in 😊 Still keen?');
    c.followUpsSent = 1;
    save();
  }
}
