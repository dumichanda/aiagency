/**
 * Decisions: finalize screening (candidate review / booking request) and the
 * owner's approve/reject/confirm/decline actions. Side effects go through
 * `io` so tests can inject fakes.
 */
import { config, settings } from './config.js';
import { db, save } from './db.js';
import * as ch from './channels.js';
import * as tg from './telegram.js';
import { defaultIo } from './io.js';
import { esc, nowIso } from './util.js';
import { findConflicts, findEscortByName, parseAmount } from './screening.js';
import { sendReply } from './receive.js';
import { personalize } from './voice.js';

export async function finalize(contact, io = defaultIo) {
  if (contact.type === 'candidate') return finalizeCandidate(contact, io);
  if (contact.type === 'customer') return finalizeCustomer(contact, io);
}

async function finalizeCandidate(contact, io) {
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
  await io.notify(lines.join('\n'), btns);
  for (const photo of contact.photos.slice(0, 4)) {
    await io.notifyPhoto(photo, `${p.name || contact.pushName || 'candidate'} — photo`);
  }
  if (contact.photos.length > 4) await io.notify(`…and ${contact.photos.length - 4} more photo(s) in the dashboard.`);
  if (settings.autoApprove?.candidates) return decideContact(contact.key, 'approve', 'auto (settings)', io);
}

async function finalizeCustomer(contact, io) {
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
  await io.send(
    contact,
    await personalize(
      'depositAsk',
      { name: contact.profile?.name, companion: p.companion, date: p.date, time: p.time },
      "Perfect — I've sent that through to confirm 😊 " +
        (settings.deposits?.enabled
          ? (settings.texts?.depositAsk || 'A small deposit locks it in — the team will send you the payment details.') + ' Give me a few minutes!'
          : 'Give me a few minutes and I\'ll lock it in for you!'),
    ),
  );
  await io.notify(lines.join('\n'), tg.keyboard([[['✅ Confirm', `book:ok:${booking.id}`], ['❌ Decline', `book:no:${booking.id}`]]]));
  if (settings.autoApprove?.bookings) return decideBooking(booking.id, 'confirm', 'auto (settings)', io);
}

export async function decideContact(key, decision, by = 'owner', io = defaultIo) {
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
    await io.send(
      c,
      await personalize(
        'candidateApproved',
        { name: c.profile?.name, city: c.profile?.city, verification: 'a 2-minute video verification follows' },
        settings.texts?.candidateApproved || "Great news — you're approved! 💜 You're on our roster now.",
      ),
    );
    if (c.channel === 'tg' && config.miniAppUrl) {
      const base = config.miniAppUrl.replace(/\/app$/, '');
      await io.sendWithAppButton(c.tgChatId, '💜 Your Nandi Studio app', `${base}/girl`);
    }
    await io.notify(`✅ Candidate <b>${esc(c.profile?.name || ch.contactLabel(c))}</b> approved — welcomed on ${c.channel === 'wa' ? 'WhatsApp' : 'Telegram'}.`);
  } else if (decision === 'reject') {
    c.stage = 'rejected';
    c.rosterActive = false;
    c.decision = { kind: 'rejected', at: nowIso(), by };
    save();
    await io.send(
      c,
      await personalize('candidateRejected', { name: c.profile?.name }, settings.texts?.candidateRejected || "Thank you so much for your interest! Unfortunately we can't take you on right now."),
    );
    await io.notify(`❌ Candidate <b>${esc(c.profile?.name || ch.contactLabel(c))}</b> rejected — polite goodbye sent.`);
  } else {
    throw new Error('decision must be approve|reject');
  }
}

export async function decideBooking(id, decision, by = 'owner', io = defaultIo) {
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
    const text = await personalize(
      'bookingConfirmed',
      { date: b.date, time: b.time, duration: b.duration, location: b.location, companion: b.companion },
      (settings.texts?.bookingConfirmed || 'Your date is confirmed! 💜\n{date} at {time}')
        .replaceAll('{date}', b.date)
        .replaceAll('{time}', b.time)
        .replaceAll('{duration}', b.duration)
        .replaceAll('{location}', b.location),
    );
    await sendToBookingCustomer(b, text, io);
    // notify the escort too — she gets the date + app link
    const escort = b.escortKey ? db.contact(b.escortKey) : findEscortByName(b.companion);
    if (escort) {
      const appUrl = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '/girl') : `http://localhost:${config.port}/girl`;
    const notice = await personalize(
      'escortBookingNotice',
      { name: escort.profile?.name, date: b.date, time: b.time, duration: b.duration, client: b.customerName, location: b.location },
      (settings.texts?.escortBookingNotice || 'Hi {name}! New date for you 💜 {date} at {time} · {duration} · Client: {client} · Where: {location}')
        .replaceAll('{name}', escort.profile?.name || '')
        .replaceAll('{date}', b.date)
        .replaceAll('{time}', b.time)
        .replaceAll('{duration}', b.duration)
        .replaceAll('{client}', b.customerName)
        .replaceAll('{location}', b.location)
        .replaceAll('{appUrl}', appUrl),
    );
      try {
        await io.send(escort, notice + `\nOpen your app to track this date: ${appUrl}`);
      } catch (err) {
        console.error('[flows] escort notify failed:', err.message);
      }
    }
    await io.notify(`✅ Booking <b>${esc(b.id)}</b> confirmed — customer notified (${esc(b.customerLabel)}).`);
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
    await sendToBookingCustomer(
      b,
      await personalize(
        'bookingDeclined',
        { date: b.date, time: b.time, companion: b.companion },
        settings.texts?.bookingDeclined || "So sorry — that slot doesn't work on our side 😔 Would you like me to check another day or time?",
      ),
      io,
    );
    await io.notify(`❌ Booking <b>${esc(b.id)}</b> declined — customer asked for an alternative.`);
  } else {
    throw new Error('decision must be confirm|decline');
  }
}

async function sendToBookingCustomer(b, text, io) {
  const contact = db.contact(b.customerKey) || { channel: b.channel, phone: b.customerPhone, tgChatId: b.customerChatId };
  try {
    await io.send(contact, text);
  } catch (err) {
    console.error('[flows] booking notify to customer failed:', err.message);
  }
}
