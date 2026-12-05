// End-to-end test: boots the real server (mock AI) on a private port and data
// dir, then drives the full platform through HTTP — screening, approvals,
// bookings, check-ins, panic, content shop, auth guards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const DATA = path.resolve('test/.tmp-e2e');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
const db = () => JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
const post = (p, body, h = {}) =>
  fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
const get = (p, h = {}) => fetch(BASE + p, { headers: h });

async function login(phone, role) {
  await post('/api/auth/code', { phone, role });
  await sleep(700);
  const code = db().loginCodes[phone].code;
  const out = await (await post('/api/auth/login', { phone, code })).json();
  return { 'x-session-token': out.token };
}

function waMsg(phone, text, photo) {
  return {
    event: 'messages.upsert',
    instance: 'e2e',
    data: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id: 'e2e_' + Math.random().toString(36).slice(2, 8) },
      pushName: 'E2E',
      status: 'RECEIVED',
      message: photo ? { imageMessage: { url: photo, mimetype: 'image/jpeg', caption: text || '' } } : { conversation: text },
    },
  };
}

async function say(phone, text, photo) {
  await post('/evolution/change-me', waMsg(phone, text, photo));
  await sleep(250);
}

before(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  server = spawn(process.execPath, ['src/index.js'], {
    env: { ...process.env, LLM_MOCK: '1', PORT: String(PORT), DATA_DIR: 'test/.tmp-e2e' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error('server did not start');
    await sleep(300);
  }
});

after(() => {
  server?.kill();
});

test('full platform: screening → approval → booking → check-ins → content', async () => {
  // 1) creator screening via WhatsApp (mock AI)
  const P = '27821110001';
  await say(P, 'Hi, I want to work for you');
  await say(P, 'My name is Thandi');
  await say(P, 'I am 23');
  await say(P, 'I live in Sandton');
  await say(P, 'Weekends mostly');
  await say(P, '', 'https://picsum.photos/400/600?1');
  await say(P, '', 'https://picsum.photos/400/600?2');
  await sleep(900);
  const owner = { 'x-app-token': db().meta.appToken };
  let pending = await (await get('/api/pending', owner)).json();
  assert.equal(pending.candidates.length, 1, 'candidate awaits review');
  assert.equal(pending.candidates[0].profile.name, 'Thandi');

  // 2) approve → verification pending → girl logs in
  assert.ok((await post(`/api/contacts/${pending.candidates[0].key}/approve`, {}, owner)).ok);
  const girl = await login(P, 'escort');
  let me = await (await get('/api/me', girl)).json();
  assert.equal(me.membership.tier, 'payg');
  assert.equal(me.verified.status, 'pending');

  // 3) owner sets membership + verifies
  assert.ok((await post(`/api/contacts/${me.key}/membership`, { tier: 'premium', months: 1 }, owner)).ok);
  assert.ok((await post(`/api/contacts/${me.key}/verify`, {}, owner)).ok);
  me = await (await get('/api/me', girl)).json();
  assert.equal(me.membership.tier, 'premium');
  assert.equal(me.verified.status, 'verified');

  // 4) client books Thandi through WhatsApp (mock AI) → escort auto-assigned + deposit
  const C = '27821110009';
  await say(C, 'Hi, I want to book Thandi');
  await say(C, 'My name is John');
  await say(C, 'I want to book Thandi');
  await say(C, 'Tonight 7pm');
  await say(C, '2 hours');
  await say(C, 'My budget is R2000');
  await say(C, 'At the Maslow hotel in Sandton');
  await sleep(900);
  me = await (await get('/api/me', girl)).json();
  assert.equal(me.bookings.length, 1, 'girl sees her booking');
  const b = me.bookings[0];
  assert.equal(b.escortKey, me.key, 'auto-assigned to Thandi');
  assert.equal(b.amount, 2000, 'budget parsed');
  assert.equal(b.deposit.required, true);

  // 5) deposit + confirm → both sides notified (console mode)
  assert.ok((await post(`/api/bookings/${b.id}/deposit`, {}, owner)).ok);
  assert.ok((await post(`/api/bookings/${b.id}/confirm`, {}, owner)).ok);

  // 6) check-ins → completed → earnings
  for (const s of ['enroute', 'arrived', 'started', 'ended']) {
    assert.ok((await post(`/api/bookings/${b.id}/checkin`, { status: s }, girl)).ok, `check-in ${s}`);
  }
  me = await (await get('/api/me', girl)).json();
  assert.equal(me.bookings[0].status, 'completed');
  assert.equal(me.earnings.weekTotal, 2000);
  assert.equal(me.earnings.monthTotal, 2000);
  assert.ok((await post(`/api/bookings/${b.id}/review`, { stars: 5, note: 'great client' }, girl)).ok);

  // 7) panic + time-off
  const panicOut = await (await post('/api/panic', { location: '-26.1,28.0' }, girl)).json();
  assert.equal(panicOut.escortName, 'Thandi');
  assert.equal((await (await get('/api/panics', owner)).json()).length, 1);
  assert.ok((await post('/api/timeoff', { from: '2026-12-10', to: '2026-12-12' }, girl)).ok);

  // 8) client app: roster, bookings, review, second request
  const client = await login(C, 'client');
  const roster = await (await get('/api/client/roster', client)).json();
  assert.equal(roster.length, 1);
  assert.equal(roster[0].name, 'Thandi');
  assert.equal(roster[0].verified, true);
  const cbookings = await (await get('/api/client/bookings', client)).json();
  assert.equal(cbookings.length, 1);
  assert.ok((await post(`/api/bookings/${b.id}/client-review`, { stars: 4 }, client)).ok);
  assert.ok((await post('/api/client/request', { companion: 'Thandi', date: 'Saturday', time: '8pm', duration: '3 hours', location: 'Radisson' }, client)).ok);
  await sleep(900);
  pending = await (await get('/api/pending', owner)).json();
  assert.equal(pending.bookings.length, 1, 'second booking request reaches owner');

  // 9) content shop: opt-in → upload → buy → mark paid → view → non-buyer blocked
  assert.ok((await post('/api/content/optin', { enabled: true }, girl)).ok);
  assert.ok((await post('/api/content/settings', { feedPrice: 199 }, girl)).ok);
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const up = await (await post('/api/content/item', { name: 'photo.png', dataBase64: tinyPng, price: 50, caption: 'tasteful' }, girl)).json();
  assert.ok(up.ok);
  let catalog = await (await get('/api/content/catalog', client)).json();
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].items.length, 1);
  assert.ok((await post('/api/content/buy', { creatorKey: catalog[0].creatorKey, itemId: up.id }, client)).ok);
  const admin = await (await get('/api/content/admin', owner)).json();
  assert.equal(admin.pending.length, 1);
  assert.ok((await post(`/api/content/purchase/${admin.pending[0].id}/paid`, {}, owner)).ok);
  const media = await get(`/api/content/media/${up.id}`, client);
  assert.ok(media.ok && (media.headers.get('content-type') || '').includes('image/png'));
  const my2 = await (await get('/api/content/my', girl)).json();
  assert.equal(my2.earningsAll, 35, '70% of R50');
  await say('27821110010', 'Hi there, I want to book');
  const other = await login('27821110010', 'client');
  assert.equal((await get(`/api/content/media/${up.id}`, other)).status, 403, 'non-buyer blocked');

  // 10) auth guards + brute-force protection
  assert.equal((await get('/api/me', {})).status, 401);
  assert.equal((await get('/api/client/roster', girl)).status, 403);
  const wrong = { phone: P, code: '0000' };
  for (let i = 0; i < 5; i++) await post('/api/auth/login', wrong);
  await post('/api/auth/code', { phone: P, role: 'escort' });
  await sleep(700);
  const freshCode = db().loginCodes[P].code;
  const afterBrute = await post('/api/auth/login', { phone: P, code: freshCode });
  assert.equal(afterBrute.status, 200, 'new code works after brute-force invalidated the old');
});

test('girl app auth: 5 wrong attempts invalidate the live code', async () => {
  const P = '27821110002';
  await say(P, 'Hi, I want to work for you');
  await say(P, 'My name is Zanele');
  await say(P, 'I am 22');
  await say(P, 'I live in Soweto');
  await say(P, 'Every day');
  await say(P, '', 'https://picsum.photos/400/600?3');
  await say(P, '', 'https://picsum.photos/400/600?4');
  await sleep(900);
  const owner = { 'x-app-token': db().meta.appToken };
  const pending = await (await get('/api/pending', owner)).json();
  assert.ok((await post(`/api/contacts/${pending.candidates[0].key}/approve`, {}, owner)).ok);
  await post('/api/auth/code', { phone: P, role: 'escort' });
  await sleep(700);
  for (let i = 0; i < 5; i++) {
    assert.equal((await post('/api/auth/login', { phone: P, code: '0000' })).status, 401);
  }
  const real = db().loginCodes[P].code;
  assert.equal((await post('/api/auth/login', { phone: P, code: real })).status, 401, 'code invalidated after 5 wrong');
});
