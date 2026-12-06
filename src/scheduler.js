import { settings } from './config.js';
import { db, save, sweepRetention } from './db.js';
import { notify } from './telegram.js';
import * as ch from './channels.js';
import { sendReply } from './flows.js';
import { personalize } from './voice.js';

/**
 * Background jobs (one tick per minute):
 *  - daily summary to Telegram at settings.dailySummaryTime (+ retention sweep)
 *  - "date is today" reminders for confirmed bookings (fuzzy-date heuristic)
 *  - session safety watch: 'started' with no 'ended' after N hours;
 *    'enroute/arrived' with no 'started' after N minutes
 *  - membership due reminders (owner + escort)
 *  - one polite follow-up when a screening chat goes quiet for followUpHours
 */

let timer = null;

export function start() {
  timer = setInterval(tick, 60_000);
  sweepRetention();
  console.log('[scheduler] started (tick every 60s)');
}

export function stop() {
  if (timer) clearInterval(timer);
}

async function tick() {
  try {
    await dailySummary();
    await todayReminders();
    await sessionWatch();
    await membershipDues();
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
  sweepRetention();
  const candidates = db.contacts().filter((c) => c.stage === 'awaiting_decision').length;
  const pending = db.bookings({ status: 'pending' }).length;
  const todays = db.bookings({ status: 'confirmed' }).filter((b) => dateLooksLikeToday(b.date, p));
  await notify(
    `📊 <b>Daily summary</b>\nWaiting on you: ${candidates} candidate(s), ${pending} booking(s)\n` +
      `Dates today: ${todays.length}` +
      (todays.length ? '\n' + todays.map((b) => `• ${esc(b.time)} ${esc(b.customerName)} — ${esc(b.companion)}`).join('\n') : ''),
  );
}

/* ── session safety watch ────────────────────────────────────── */

async function sessionWatch() {
  const startedHours = Number(settings.sessionWatch?.startedHours || 0);
  const enrouteMinutes = Number(settings.sessionWatch?.enrouteMinutes || 0);
  if (!startedHours && !enrouteMinutes) return;
  const now = Date.now();

  for (const b of db.bookings()) {
    if (!Array.isArray(b.timeline) || !b.timeline.length) continue;
    const last = b.timeline[b.timeline.length - 1];
    const started = b.timeline.find((t) => t.status === 'started');
    const ended = b.timeline.find((t) => t.status === 'ended');

    // started but never ended
    if (startedHours && started && !ended && !b.sessionAlerted) {
      if (now - Date.parse(started.at) > startedHours * 3600_000) {
        b.sessionAlerted = true;
        save();
        await notify(
          `⏳ <b>Session watch</b>: ${esc(b.companion)} pressed "session started" ${startedHours}h+ ago with no "ended" (${esc(b.customerName)}, ${esc(b.date)} ${esc(b.time)}).\nCheck on her if she isn't answering.`,
        );
      }
      continue;
    }

    // on the way / arrived but never started
    if (enrouteMinutes && !started && !ended && ['enroute', 'arrived'].includes(last.status) && !b.enrouteAlerted) {
      if (now - Date.parse(last.at) > enrouteMinutes * 60_000) {
        b.enrouteAlerted = true;
        save();
        await notify(
          `⏳ <b>Check-in watch</b>: ${esc(b.companion)} marked "${last.status}" ${enrouteMinutes}min+ ago with no "session started" (${esc(b.customerName)}).\nCheck on her if she isn't answering.`,
        );
      }
    }
  }
}

/* ── membership dues ─────────────────────────────────────────── */

async function membershipDues() {
  const tiers = settings.memberships?.tiers || {};
  const remindBefore = Number(settings.memberships?.remindDaysBefore || 3);
  if (!remindBefore) return;
  const now = Date.now();
  for (const c of db.contacts()) {
    if (!c.rosterActive || !c.membership || c.membership.tier === 'payg' || !c.membership.paidUntil) continue;
    const due = Date.parse(c.membership.paidUntil);
    if (!Number.isFinite(due)) continue;
    const daysLeft = Math.ceil((due - now) / 86400_000);
    if (daysLeft > remindBefore) continue;
    // nudge at most once a day
    if (c.membershipNudgedAt && now - Date.parse(c.membershipNudgedAt) < 20 * 3600_000) continue;
    c.membershipNudgedAt = new Date().toISOString();
    save();
    const t = tiers[c.membership.tier] || {};
    if (daysLeft < 0) {
      await notify(`💳 <b>${esc(c.profile?.name || c.key)}</b>'s ${esc(t.label || c.membership.tier)} plan expired ${-daysLeft} day(s) ago.`);
      await ch.send(c, `Hi! Your ${t.label || 'plan'} plan has expired 💜 Send your eWallet or voucher code on WhatsApp to reactivate and keep your ${t.split || 'split'} split.`);
    } else {
      await notify(`💳 <b>${esc(c.profile?.name || c.key)}</b>'s ${esc(t.label || c.membership.tier)} plan is due in ${daysLeft} day(s).`);
      await ch.send(c, `Hi! Your ${t.label || 'plan'} plan is due in ${daysLeft} day(s) 💜 Send your eWallet or voucher code on WhatsApp to renew.`);
    }
  }
}

/* ── screening follow-ups ─────────────────────────────────────── */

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
    await sendReply(c, await personalize('followUp', { name: c.profile?.name, stage: c.stage }, settings.texts?.followUp || 'Hi! Just checking in 😊 Still keen?'));
    c.followUpsSent = 1;
    save();
  }
}
