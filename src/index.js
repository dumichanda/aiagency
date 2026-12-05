import { config, mask, missingCritical } from './config.js';
import { db } from './db.js';
import { createApp } from './webhook.js';
import { startBot } from './telegram.js';
import * as flows from './flows.js';
import * as scheduler from './scheduler.js';

const appToken = db.ensureAppToken(config.appToken || undefined);

console.log('');
console.log('════════════════════════════════════════════════');
console.log('  Agency Agent — WhatsApp + Telegram AI screening');
console.log('════════════════════════════════════════════════');
console.log(
  `  AI brain     : ${config.llm.mock ? 'MOCK (canned replies)' : `${config.llm.model || '(LLM_MODEL missing!)'} @ ${config.llm.baseUrl}`}`,
);
console.log(
  `  WhatsApp     : ${config.evolution.instance ? `${config.evolution.instance} @ ${config.evolution.url || '(no URL!)'}` : '(not configured — replies print to console)'}`,
);
console.log(
  `  Telegram bot : ${config.telegram.token ? 'token ' + mask(config.telegram.token) : '(not configured — prints to console)'}`,
);
console.log(`  Owners       : ${config.telegram.ownerIds.length ? config.telegram.ownerIds.join(', ') : '(none — set TELEGRAM_OWNER_IDS)'}`);
console.log('');

const missing = missingCritical();
if (missing.length) {
  console.log(`  ⚠ Not yet configured: ${missing.join(', ')}`);
  console.log('    The service still starts in degraded (console) mode. Fill in .env and restart.');
  console.log('');
}

startBot({
  onCallback: flows.handleCallback,
  onCommand: flows.handleCommand,
  onContactMessage: flows.handleTelegramContact,
});
scheduler.start();

const app = createApp(flows.handleEvolutionEvent);
const server = app.listen(config.port, () => {
  console.log(`  HTTP       : http://localhost:${config.port}`);
  console.log(`  Webhook    : POST /evolution/${config.webhookSecret}`);
  console.log(`  Dashboard  : http://localhost:${config.port}/app  (token: ${appToken})`);
  if (config.miniAppUrl) console.log(`  Mini App   : ${config.miniAppUrl}`);
  console.log('');
});

function shutdown() {
  console.log('\nbye 👋');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
