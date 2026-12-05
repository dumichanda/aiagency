import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const DB_FILE = () => path.join(config.dataDir, 'db.json');

let state = null;
let saveTimer = null;

function blank() {
  return {
    meta: { version: 1, createdAt: new Date().toISOString(), appToken: null },
    contacts: {}, // key -> contact  (key = "wa_<phone>" | "tg_<id>")
    bookings: [],
    events: [],
    processedIds: [], // WhatsApp message ids already handled (dedupe)
    sentIds: [], // WhatsApp message ids we sent ourselves via the API
    scheduler: { lastDailySummary: null },
    connection: { state: null, at: null },
    lastQr: null,
  };
}

function load() {
  try {
    if (fs.existsSync(DB_FILE())) {
      state = { ...blank(), ...JSON.parse(fs.readFileSync(DB_FILE(), 'utf8')) };
      return;
    }
  } catch (err) {
    console.error('[db] failed to load, starting fresh:', err.message);
  }
  state = blank();
}
load();

function writeNow() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = DB_FILE() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, DB_FILE());
  } catch (err) {
    console.error('[db] save failed:', err.message);
  }
}

/** Debounced save — call freely after any mutation. */
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeNow, 250);
}

/** Write immediately (used before process.exit in scripts). */
export function flush() {
  clearTimeout(saveTimer);
  writeNow();
}

export const db = {
  get state() {
    return state;
  },

  contact(key) {
    return state.contacts[key] || null;
  },

  contacts() {
    return Object.values(state.contacts);
  },

  upsertContact(patch) {
    const key = patch.key;
    if (!key) throw new Error('upsertContact requires a key');
    if (!state.contacts[key]) {
      state.contacts[key] = {
        key,
        channel: patch.channel,
        phone: patch.phone ?? null,
        tgId: patch.tgId ?? null,
        tgChatId: patch.tgChatId ?? null,
        tgUsername: null,
        pushName: '',
        type: null, // 'candidate' | 'customer' | null
        stage: 'new', // new|probing|screening|awaiting_decision|active|rejected|pending_booking|booked|idle
        profile: {},
        photos: [],
        conversation: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastInboundAt: null,
        lastOutboundAt: null,
        pausedUntil: null,
        followUpsSent: 0,
        probeCount: 0,
        notes: [],
        rosterActive: false,
        decision: null,
      };
    }
    const c = state.contacts[key];
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) c[k] = v;
    }
    c.updatedAt = new Date().toISOString();
    save();
    return c;
  },

  addMessage(key, msg) {
    const c = state.contacts[key];
    if (!c) return;
    c.conversation.push({ at: new Date().toISOString(), ...msg });
    if (c.conversation.length > 300) c.conversation = c.conversation.slice(-300);
    c.updatedAt = new Date().toISOString();
    save();
  },

  addBooking(b) {
    state.bookings.unshift(b);
    if (state.bookings.length > 2000) state.bookings.length = 2000;
    save();
    return b;
  },

  getBooking(id) {
    return state.bookings.find((b) => b.id === id) || null;
  },

  updateBooking(id, patch) {
    const b = this.getBooking(id);
    if (b) Object.assign(b, patch, { updatedAt: new Date().toISOString() });
    save();
    return b;
  },

  bookings(filter = {}) {
    return state.bookings.filter((b) => !filter.status || b.status === filter.status);
  },

  logEvent(kind, data) {
    state.events.unshift({ at: new Date().toISOString(), kind, data });
    if (state.events.length > 500) state.events.length = 500;
    save();
  },

  /** Returns true if this WhatsApp message id was already handled. */
  seenMessage(id) {
    if (!id) return false;
    if (state.processedIds.includes(id)) return true;
    state.processedIds.push(id);
    if (state.processedIds.length > 1000) state.processedIds = state.processedIds.slice(-1000);
    save();
    return false;
  },

  /** Records a message id as sent by us via the Evolution API. */
  seenSent(id) {
    if (!id) return;
    state.sentIds.push(id);
    if (state.sentIds.length > 500) state.sentIds = state.sentIds.slice(-500);
    save();
  },

  /** True if we sent this message id ourselves. */
  wasSentByUs(id) {
    return Boolean(id) && state.sentIds.includes(id);
  },

  /** Stable dashboard token: explicit override or auto-generated once. */
  ensureAppToken(explicit) {
    if (explicit) state.meta.appToken = explicit;
    else if (!state.meta.appToken) state.meta.appToken = crypto.randomBytes(16).toString('hex');
    save();
    return state.meta.appToken;
  },

  setState(patch) {
    Object.assign(state, patch);
    save();
  },
};
