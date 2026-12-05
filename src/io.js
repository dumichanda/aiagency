/**
 * Default side-effect adapters for the brain (WhatsApp/Telegram sends and
 * owner notifications). Everything in decisions/receive/commands accepts an
 * `io` param defaulting to this, so tests can pass fakes.
 */
import * as ch from './channels.js';
import * as tg from './telegram.js';

export const defaultIo = {
  /** Send a text message to a contact on their channel. */
  send: (contact, text) => ch.send(contact, text),
  /** Send a photo we received to a contact. */
  sendPhoto: (contact, photo, caption) => ch.sendPhoto(contact, photo, caption),
  /** Owner notification (HTML allowed). */
  notify: (text, extra) => tg.notify(text, extra),
  /** Send a received photo to the owner. */
  notifyPhoto: (photo, caption) => tg.sendPhotoTo(tg.notifyChat(), photo, caption),
  /** Plain message to an arbitrary chat. */
  sendMessage: (chatId, text, extra) => tg.sendMessage(chatId, text, extra),
  /** Inline keyboard helper. */
  keyboard: (rows) => tg.keyboard(rows),
  /** Mini App button message. */
  sendWithAppButton: (chatId, text, url) => tg.sendWithAppButton(chatId, text, url),
};
