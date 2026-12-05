import TelegramBot from 'node-telegram-bot-api';
import { config } from './config.js';

/**
 * Telegram side:
 *  - owner control room (commands, Approve/Reject inline buttons, notifications)
 *  - optional inbound screening: strangers chat with the same AI brain
 *  - photo/voice plumbing for both directions
 */

let bot = null;
const fileUrlCache = new Map();

export function botReady() {
  return Boolean(bot);
}

export function notifyChat() {
  return config.telegram.notifyChatId || config.telegram.ownerIds[0] || null;
}

function isOwner(id) {
  return config.telegram.ownerIds.includes(id);
}

export function startBot(handlers) {
  if (!config.telegram.token) {
    console.log('[telegram] TELEGRAM_BOT_TOKEN not set — Telegram features print to console');
    return;
  }
  bot = new TelegramBot(config.telegram.token, { polling: true });

  bot.on('callback_query', async (q) => {
    try {
      if (!isOwner(q.from?.id)) {
        await bot.answerCallbackQuery(q.id, { text: 'Not authorised' });
        return;
      }
      const result = await handlers.onCallback(q.data, q);
      await bot.answerCallbackQuery(q.id, { text: typeof result === 'string' ? result : 'Done' });
    } catch (err) {
      console.error('[telegram] callback error:', err.message);
      try {
        await bot.answerCallbackQuery(q.id, { text: 'Error: ' + err.message.slice(0, 180) });
      } catch {}
    }
  });

  bot.onText(/^\/(\w+)(@\w+)?/, async (msg, match) => {
    try {
      if (!isOwner(msg.from?.id)) {
        const cmd = match[1].toLowerCase();
        if (cmd === 'start' || cmd === 'help') {
          // tell anyone their chat id — this is how the owner gets theirs on first setup
          await sendMessage(msg.chat.id, `Hi! Your chat id is ${msg.chat.id}.`);
          return;
        }
        // any other command from a stranger acts like saying hi
        await handlers.onContactMessage(msg);
        return;
      }
      await handlers.onCommand(match[1].toLowerCase(), msg);
    } catch (err) {
      console.error('[telegram] command error:', err.message);
      await sendMessage(msg.chat.id, 'Error: ' + err.message);
    }
  });

  bot.on('message', async (msg) => {
    try {
      if (msg.text && msg.text.startsWith('/')) return; // handled by onText
      if (isOwner(msg.from?.id)) return; // owner free text reserved for future features
      await handlers.onContactMessage(msg);
    } catch (err) {
      console.error('[telegram] contact message error:', err.message);
    }
  });

  bot.on('polling_error', (e) => console.error('[telegram] polling error:', e.code || e.message));
  console.log('[telegram] bot started (long polling)');
}

export async function sendMessage(chatId, text, extra = {}) {
  if (!bot || !chatId) {
    console.log(`\n[TG→ ${chatId ?? 'console'}] ${String(text).replace(/\n/g, ' | ')}\n`);
    return null;
  }
  try {
    return await bot.sendMessage(chatId, text, extra);
  } catch (err) {
    console.error('[telegram] sendMessage:', err.message);
    return null;
  }
}

/** Owner notification (HTML formatting allowed). */
export async function notify(text, extra = {}) {
  const chatId = notifyChat();
  if (!chatId) {
    console.log(`\n[TG] ${String(text).replace(/\n/g, ' | ')}\n`);
    return null;
  }
  return sendMessage(chatId, text, { parse_mode: 'HTML', ...extra });
}

/** Plain-text message to a contact's chat (no HTML parsing — their text may contain < >). */
export async function botSend(chatId, text) {
  return sendMessage(chatId, text);
}

/** Send a photo we received (by Telegram fileId or http url) to any chat. */
export async function sendPhotoTo(chatId, photo, caption = '') {
  if (!bot || !chatId) {
    console.log(`[TG photo→ ${chatId ?? 'console'}] ${caption}`);
    return null;
  }
  try {
    if (photo.fileId) return await bot.sendPhoto(chatId, photo.fileId, { caption });
    if (photo.url) return await bot.sendPhoto(chatId, photo.url, { caption });
  } catch (err) {
    console.error('[telegram] sendPhoto failed:', err.message);
  }
  return notify(caption || '(photo)');
}

export async function fileUrl(fileId) {
  if (!bot || !fileId) return null;
  if (fileUrlCache.has(fileId)) return fileUrlCache.get(fileId);
  const f = await bot.getFile(fileId);
  const url = `https://api.telegram.org/file/bot${config.telegram.token}/${f.file_path}`;
  fileUrlCache.set(fileId, url);
  return url;
}

export function keyboard(rows) {
  return {
    reply_markup: {
      inline_keyboard: rows.map((row) => row.map((b) => ({ text: b[0], callback_data: b[1] }))),
    },
  };
}

export function webAppButton(url, text = '📱 Dashboard') {
  return { reply_markup: { inline_keyboard: [[{ text, web_app: { url } }]] } };
}

/** Multiple web-app buttons, one per row: [[label, url], …] */
export function webAppButtons(rows) {
  return {
    reply_markup: {
      inline_keyboard: rows.map((row) => row.map(([text, url]) => ({ text, web_app: { url } }))),
    },
  };
}

/** Send a message with a single Telegram Mini App button. */
export async function sendWithAppButton(chatId, text, url) {
  if (!bot || !chatId) {
    console.log(`[TG→ ${chatId ?? 'console'}] ${text} ${url}`);
    return null;
  }
  try {
    return await bot.sendMessage(chatId, text, webAppButton(url));
  } catch (err) {
    console.error('[telegram] sendWithAppButton:', err.message);
    return null;
  }
}

/** Send a photo from an in-memory buffer (QR codes). */
export async function sendPhotoBuffer(chatId, buffer, caption = '') {
  if (!bot || !chatId) {
    console.log(`[TG photo→ ${chatId ?? 'console'}] ${caption}`);
    return null;
  }
  try {
    return await bot.sendPhoto(chatId, buffer, { caption });
  } catch (err) {
    console.error('[telegram] sendPhoto:', err.message);
    return null;
  }
}
