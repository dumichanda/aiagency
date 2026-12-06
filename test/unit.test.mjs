// Unit tests: pure helpers + database, no server, no channels.
process.env.DATA_DIR = 'test/.tmp-unit';
process.env.DB_PASSPHRASE = 'unit-test-pass';
process.env.LLM_MOCK = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { config } = await import('../src/config.js');
const { db, flush } = await import('../src/db.js');
const flows = await import('../src/flows.js');
const llm = await import('../src/llm.js');

test('db: writes encrypted at rest when DB_PASSPHRASE is set', () => {
  const c = db.upsertContact({ key: 'wa_111', channel: 'wa', phone: '111' });
  c.profile = { name: 'Secret' };
  flush();
  const raw = fs.readFileSync(`${config.dataDir}/db.json`, 'utf8');
  assert.ok(raw.startsWith('ENC1:'), 'db.json must be ciphertext');
  assert.ok(!raw.includes('Secret'), 'plaintext must not leak into the file');
});

test('db: byPhone finds contacts across channels', () => {
  db.upsertContact({ key: 'wa_27820001', channel: 'wa', phone: '27820001' });
  assert.equal(db.byPhone('2782 0001')?.key, 'wa_27820001');
  assert.equal(db.byPhone('999')?.key ?? null, null);
});

test('flows.parseAmount: money strings to numbers', () => {
  assert.equal(flows.parseAmount('R1500'), 1500);
  assert.equal(flows.parseAmount('about 2,500 rand'), 2500);
  assert.equal(flows.parseAmount('no money here'), null);
});

test('flows.missingFields: candidate requirements + photos gate', () => {
  const c = db.upsertContact({ key: 'wa_222', channel: 'wa', phone: '222' });
  c.type = 'candidate';
  c.profile = { name: 'A', age: 21, city: 'JHB' };
  c.photos = [];
  assert.deepEqual(flows.missingFields(c), ['availability', 'photos']);
  c.photos = [{ url: 'x' }, { url: 'y' }];
  assert.deepEqual(flows.missingFields(c), ['availability']);
});

test('llm.parseJsonReply: fenced and noisy JSON', () => {
  assert.deepEqual(llm.parseJsonReply('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(llm.parseJsonReply('sure! {"a": [1,2]} thanks'), { a: [1, 2] });
  assert.throws(() => llm.parseJsonReply('not json at all'));
});

test('llm: mock mode classifies candidate vs customer', async () => {
  const out = await llm.chatJSON([
    { role: 'system', content: 'TASK: CLASSIFY' },
    { role: 'user', content: 'hi I want to work for you' },
  ]);
  assert.equal(out.type, 'candidate');
});

test('voice.personalize: falls back to the template in mock mode', async () => {
  const { personalize } = await import('../src/voice.js');
  assert.equal(await personalize('candidateApproved', { name: 'Thandi' }, 'You are approved! 💜'), 'You are approved! 💜');
});

/* ── dependency-injection seam: the brain with fake channels ── */

const { decideContact, checkIn, panic } = await import('../src/flows.js');

function fakeIo() {
  const calls = { sent: [], notified: [], photos: [] };
  return {
    calls,
    send: async (contact, text) => calls.sent.push({ key: contact.key, text }),
    sendPhoto: async (contact, photo, caption) => calls.sent.push({ key: contact.key, photo, caption }),
    notify: async (text) => calls.notified.push(text),
    notifyPhoto: async (photo, caption) => calls.photos.push(caption),
    sendMessage: async (chatId, text) => calls.sent.push({ chatId, text }),
    keyboard: (rows) => ({ reply_markup: { inline_keyboard: rows } }),
    sendWithAppButton: async (chatId, text) => calls.sent.push({ chatId, text }),
  };
}

test('decideContact approve: welcome sent + roster active, via fake io', async () => {
  const c = db.upsertContact({ key: 'wa_333', channel: 'wa', phone: '333' });
  c.type = 'candidate';
  const io = fakeIo();
  await decideContact(c.key, 'approve', 'unit-test', io);
  assert.equal(c.stage, 'active');
  assert.equal(c.rosterActive, true);
  assert.ok(io.calls.sent.some((s) => s.key === 'wa_333' && /approved/i.test(s.text)), 'welcome sent via injected io');
  assert.ok(io.calls.notified.some((t) => /approved/i.test(t)), 'owner notified via injected io');
});

test('checkIn: timeline + owner alert, no WhatsApp touched', async () => {
  const c = db.upsertContact({ key: 'wa_444', channel: 'wa', phone: '444' });
  c.type = 'candidate';
  const io = fakeIo();
  const b = db.addBooking({ id: 'b_unit1', createdAt: new Date().toISOString(), status: 'confirmed', customerKey: 'wa_x', escortKey: c.key, date: 'Today', time: '9pm', timeline: [] });
  await checkIn(b.id, 'started', null, c.key, io);
  assert.equal(b.timeline.at(-1).status, 'started');
  assert.equal(b.status, 'confirmed');
  assert.ok(io.calls.notified.some((t) => t.includes('session started')));
  await checkIn(b.id, 'ended', null, c.key, io);
  assert.equal(b.status, 'completed');
});

test('panic: alert carries escort, client and location', async () => {
  const c = db.upsertContact({ key: 'wa_555', channel: 'wa', phone: '555' });
  c.type = 'candidate';
  c.profile = { name: 'Zanele' };
  db.addBooking({ id: 'b_unit2', createdAt: new Date().toISOString(), status: 'confirmed', customerKey: 'wa_y', escortKey: c.key, customerName: 'Kofi', customerLabel: '+277', date: 'Today', time: '10pm', location: 'Melrose Arch', timeline: [] });
  const io = fakeIo();
  const p = await panic(c.key, { location: '-26.1,28.0' }, io);
  assert.equal(p.escortName, 'Zanele');
  assert.ok(io.calls.notified[0].includes('PANIC'));
  assert.ok(io.calls.notified[0].includes('Kofi'));
  assert.ok(io.calls.notified[0].includes('-26.1,28.0'));
});
