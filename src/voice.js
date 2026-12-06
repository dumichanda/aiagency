/**
 * Live persona messages: the LLM writes them in the concierge's voice — warm,
 * flirty, open and explicit where it helps, in the contact's own language.
 * The settings.json `texts` stay as fallbacks: mock mode, a dead LLM or any
 * error silently drops back to them, so the platform never stalls on a message.
 */
import { config, settings } from './config.js';
import * as llm from './llm.js';
import { todayStr } from './util.js';

/**
 * @param {string} kind      message kind ('candidateApproved', 'bookingConfirmed', …)
 * @param {Object} context   what the message is about (names, booking fields…)
 * @param {string} fallback  the settings.json template text
 * @returns {Promise<string>} the message to send
 */
export async function personalize(kind, context, fallback) {
  if (config.llm.mock) return fallback;
  try {
    const a = settings.agency || {};
    const sys = `You are ${settings.persona?.name || 'Naledi'}, the receptionist of ${a.name}, an escort agency in ${a.city}.
${settings.persona?.style || ''}
TASK: WRITE-ONE-MESSAGE
Write the single WhatsApp message described below, in the contact's own language, in your voice: warm, flirty, open and explicit where it helps. One or two short messages, WhatsApp style, emojis welcome. Ask a question only if the message is meant to. Output ONLY the message text, nothing else.
Today is ${todayStr(a.timezone)}.`;
    const user = `Message kind: ${kind}
Context (JSON): ${JSON.stringify(context)}
It must convey: ${fallback}`;
    const out = await llm.chatText([
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ]);
    return out || fallback;
  } catch {
    return fallback;
  }
}
