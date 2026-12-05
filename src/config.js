import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
const env = process.env;

export const config = {
  port: Number(env.PORT || 3333),
  webhookSecret: env.WEBHOOK_SECRET || 'change-me',
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
  appToken: env.APP_TOKEN || '',
  dbPassphrase: env.DB_PASSPHRASE || '',
  miniAppUrl: (env.MINIAPP_URL || '').replace(/\/+$/, ''),

  evolution: {
    url: (env.EVOLUTION_URL || '').replace(/\/+$/, ''),
    apiKey: env.EVOLUTION_API_KEY || '',
    instance: env.EVOLUTION_INSTANCE || '',
  },

  llm: {
    baseUrl: (env.LLM_BASE_URL || 'https://api.abliteration.ai/v1').replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || '',
    audioBaseUrl: (env.LLM_AUDIO_BASE_URL || env.LLM_BASE_URL || 'https://api.abliteration.ai/v1').replace(/\/+$/, ''),
    audioModel: env.LLM_AUDIO_MODEL || 'whisper-1',
    transcribe: env.LLM_TRANSCRIBE !== '0',
    reasoningEffort: env.LLM_REASONING_EFFORT || '',
    mock: ['1', 'true', 'yes'].includes(String(env.LLM_MOCK || '').toLowerCase()),
  },

  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || '',
    ownerIds: (env.TELEGRAM_OWNER_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number)
      .filter(Boolean),
    notifyChatId: env.TELEGRAM_NOTIFY_CHAT_ID ? Number(env.TELEGRAM_NOTIFY_CHAT_ID) : null,
  },
};

let loaded = {};
try {
  loaded = JSON.parse(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8'));
} catch (err) {
  console.error('[config] Could not read settings.json:', err.message);
  loaded = {};
}
export const settings = loaded;

export function mask(v) {
  if (!v) return '(not set)';
  const s = String(v);
  if (s.length <= 8) return '****';
  return s.slice(0, 4) + '…' + s.slice(-4);
}

/** Things that are required for the real (non-mock) pipeline. */
export function missingCritical() {
  const miss = [];
  if (!config.llm.mock) {
    if (!config.llm.baseUrl) miss.push('LLM_BASE_URL');
    if (!config.llm.model) miss.push('LLM_MODEL');
  }
  if (!config.evolution.url) miss.push('EVOLUTION_URL');
  if (!config.evolution.apiKey) miss.push('EVOLUTION_API_KEY');
  if (!config.evolution.instance) miss.push('EVOLUTION_INSTANCE');
  if (!config.telegram.token) miss.push('TELEGRAM_BOT_TOKEN');
  if (!config.telegram.ownerIds.length) miss.push('TELEGRAM_OWNER_IDS');
  return miss;
}
