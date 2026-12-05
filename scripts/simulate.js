#!/usr/bin/env node
/**
 * Simulate the whole pipeline without WhatsApp, Telegram or AI keys.
 *
 * Examples (run from the agency-agent folder):
 *   node scripts/simulate.js --mock --reset
 *   node scripts/simulate.js --mock --phone 27821110001 "Hi, I want to work for you"
 *   node scripts/simulate.js --mock --phone 27821110001 "My name is Thandi"
 *   node scripts/simulate.js --mock --phone 27821110001 --photo https://example.com/1.jpg
 *   node scripts/simulate.js --mock --channel tg --phone 555000111 "Hi, I want to book tonight"
 *   node scripts/simulate.js --mock --candidate-ok wa_27821110001
 *   node scripts/simulate.js --mock --book-ok b_xxx
 *   node scripts/simulate.js --state
 */
if (process.argv.includes('--mock')) process.env.LLM_MOCK = '1';

const fs = await import('node:fs');
const path = await import('node:path');
const { config } = await import('../src/config.js');
const { db, flush } = await import('../src/db.js');
const flows = await import('../src/flows.js');

const argv = process.argv.slice(2).filter((a) => a !== '--mock');

const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const name = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[name] = next;
      i++;
    } else {
      flags[name] = true;
    }
  } else {
    positional.push(a);
  }
}
const message = positional.join(' ');

function exit(code = 0) {
  flush();
  process.exit(code);
}

if (flags.reset) {
  const dbFile = path.join(config.dataDir, 'db.json');
  fs.rmSync(dbFile, { force: true });
  console.log('reset', dbFile);
  process.exit(0);
}

if (flags.state) {
  const contacts = db.contacts().map((c) => ({ key: c.key, type: c.type, stage: c.stage, profile: c.profile, photos: (c.photos || []).length }));
  console.log(JSON.stringify({ contacts, bookings: db.bookings() }, null, 2));
  exit();
}

if (flags['candidate-ok']) {
  await flows.decideContact(flags['candidate-ok'], 'approve', 'simulate');
  console.log('candidate approved:', flags['candidate-ok']);
  exit();
}
if (flags['candidate-no']) {
  await flows.decideContact(flags['candidate-no'], 'reject', 'simulate');
  console.log('candidate rejected:', flags['candidate-no']);
  exit();
}
if (flags['book-ok']) {
  await flows.decideBooking(flags['book-ok'], 'confirm', 'simulate');
  console.log('booking confirmed:', flags['book-ok']);
  exit();
}
if (flags['book-no']) {
  await flows.decideBooking(flags['book-no'], 'decline', 'simulate');
  console.log('booking declined:', flags['book-no']);
  exit();
}

if (!message && !flags.photo) {
  console.log('Nothing to send.');
  console.log('Usage: node scripts/simulate.js [--mock] [--phone 27…] [--channel wa|tg] [--photo URL] "message"');
  exit(1);
}

const channel = flags.channel || 'wa';
const phone = flags.phone || (channel === 'wa' ? '27821110001' : '555000111');

if (channel === 'tg') {
  const key = 'tg_' + phone;
  const contact = db.upsertContact({ key, channel: 'tg', tgId: phone, tgChatId: Number(phone), pushName: 'Sim Contact' });
  await flows.receive(contact, { text: message, caption: '', mediaType: null, mediaUrl: null, fileId: null, mimetype: null });
} else {
  const messagePayload = flags.photo
    ? { imageMessage: { url: flags.photo, mimetype: 'image/jpeg', caption: message || '' } }
    : { conversation: message };
  const evt = {
    event: 'messages.upsert',
    instance: 'simulate',
    data: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id: 'sim_' + Math.random().toString(36).slice(2, 10) },
      pushName: 'Sim Contact',
      status: 'RECEIVED',
      message: messagePayload,
    },
  };
  await flows.handleEvolutionEvent(evt);
}

const key = (channel === 'wa' ? 'wa_' : 'tg_') + phone;
const c = db.contact(key);
if (c) {
  console.log('\n── contact state ──');
  console.log(JSON.stringify({ key, type: c.type, stage: c.stage, profile: c.profile, photos: c.photos.length, pausedUntil: c.pausedUntil }, null, 2));
  const pending = flows.pendingData();
  if (pending.candidates.some((x) => x.key === key)) console.log('→ waiting for your approval (candidate)');
  if (pending.bookings.length) console.log('→ pending booking ids:', pending.bookings.map((b) => b.id).join(', '));
}
exit();
