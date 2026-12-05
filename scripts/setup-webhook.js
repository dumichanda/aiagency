#!/usr/bin/env node
/**
 * Point your Evolution API instance's webhook at this agent (and optionally
 * create the WhatsApp instance).
 *
 * Usage:
 *   node scripts/setup-webhook.js <base-url-of-THIS-agent> [--create <instanceName>]
 *
 * Examples:
 *   node scripts/setup-webhook.js http://localhost:3333 --create agency
 *   node scripts/setup-webhook.js http://host.docker.internal:3333
 *     (use host.docker.internal when Evolution runs in Docker and the agent runs
 *      on the host machine)
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import * as evo from '../src/evolution.js';

const argv = process.argv.slice(2);
const baseUrl = argv.find((a) => !a.startsWith('--'));

function argOf(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function saveQr(b64, label) {
  const clean = String(b64).replace(/^data:image\/png;base64,/, '');
  fs.mkdirSync(config.dataDir, { recursive: true });
  const file = path.join(config.dataDir, 'qr.png');
  fs.writeFileSync(file, Buffer.from(clean, 'base64'));
  console.log(`${label} saved to ${file}`);
  console.log('Open it and scan with WhatsApp on the agency phone: Settings → Linked devices → Link a device.');
}

if (!baseUrl) {
  console.log('Usage: node scripts/setup-webhook.js <base-url-of-THIS-agent> [--create <instanceName>]');
  console.log('Example: node scripts/setup-webhook.js http://localhost:3333 --create agency');
  process.exit(1);
}

try {
  if (argv.includes('--create')) {
    const name = argOf('--create') || 'agency';
    console.log(`Creating WhatsApp instance "${name}"…`);
    const out = await evo.createInstance(name);
    console.log('  created:', out?.instance?.instanceName, '| state:', out?.instance?.state);
    if (out?.hash) console.log('  instance token (hash):', out.hash);
    if (out?.qrcode?.base64) saveQr(out.qrcode.base64, 'QR');
  }

  if (!config.evolution.instance) {
    console.error('EVOLUTION_INSTANCE is not set in .env — run again with --create <name> or set it manually.');
    process.exit(1);
  }

  const state = await evo.connectionState();
  console.log('WhatsApp connection state:', state || '(unknown — instance may be off)');
  if (state && String(state).toLowerCase() !== 'open') {
    try {
      const qr = await evo.connectInstance();
      const b64 = qr?.base64 || qr?.qrcode?.base64;
      if (b64) saveQr(b64, 'Not connected — QR');
    } catch (err) {
      console.log('(could not fetch QR:', err.message + ')');
    }
  }

  const { out, url } = await evo.setWebhook(baseUrl);
  console.log('\nWebhook configured ✓');
  console.log('  target:', url);
  console.log('  reply :', JSON.stringify(out).slice(0, 200));
  if (/localhost|127\.0\.0\.1/.test(url)) {
    console.log('\nTip: if Evolution API runs inside Docker, use http://host.docker.internal:' + config.port);
    console.log('     instead of localhost — inside a container "localhost" is the container itself.');
  }
  console.log('\nNext: start the agent (npm start) if it is not running yet.');
} catch (err) {
  console.error('Failed:', err.message);
  process.exit(1);
}
