import * as evo from './evolution.js';
import * as tg from './telegram.js';

/**
 * Channel-agnostic send layer. A contact lives on WhatsApp (wa) or Telegram (tg);
 * everything downstream (flows) talks to contacts through these helpers only.
 */

export function contactKey(channel, id) {
  return `${channel}_${id}`;
}

export function contactLabel(contact) {
  if (contact.channel === 'wa') return `+${contact.phone}`;
  return contact.tgUsername ? '@' + contact.tgUsername : `TG ${contact.tgId}`;
}

export async function send(contact, text) {
  if (contact.channel === 'wa') return evo.sendText(contact.phone, text);
  return tg.botSend(contact.tgChatId, text);
}

export async function sendPhoto(contact, photo, caption = '') {
  if (contact.channel === 'wa') {
    if (photo.url) return evo.sendImage(contact.phone, photo.url, caption);
    return send(contact, caption || '(photo)');
  }
  return tg.sendPhotoTo(contact.tgChatId, photo, caption);
}

/** Best http URL for a stored photo (WA media url, or a Telegram file link). */
export async function photoHttpUrl(photo) {
  if (photo?.url) return photo.url;
  if (photo?.fileId) return tg.fileUrl(photo.fileId);
  return null;
}

export async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed ${res.status} for ${String(url).slice(0, 80)}`);
  return Buffer.from(await res.arrayBuffer());
}
