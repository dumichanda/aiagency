/**
 * Façade over the brain modules. Consumers (index, api, scheduler, webhook,
 * scripts, tests) import from here; the implementation lives in:
 *   screening.js — classification, prompts, extraction, conflicts (pure-ish)
 *   receive.js   — inbound events, the shared receive/route core, check-ins, panic
 *   decisions.js — finalize + the owner's approve/reject/confirm/decline
 *   commands.js  — Telegram commands, callbacks, dashboard serializers
 * Side-effectful functions accept an optional `io` (defaults to real adapters).
 */
export { handleEvolutionEvent, handleTelegramContact, receive, sendReply, checkIn, panic, extractWaMessage } from './receive.js';
export { finalize, decideContact, decideBooking } from './decisions.js';
export { handleCallback, handleCommand, pendingData, serializeContact, serializeBooking } from './commands.js';
export {
  missingFields,
  parseAmount,
  classify,
  greetingFor,
  buildScreeningPrompt,
  historyFor,
  mergeExtracted,
  supportReply,
  rosterSummary,
  findEscortByName,
  findConflicts,
  timeOffWeekdays,
  FIELD_QUESTIONS,
} from './screening.js';
