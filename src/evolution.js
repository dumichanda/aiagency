import { config } from './config.js';
import { db } from './db.js';

/**
 * Evolution API v2 client.
 * Shapes follow the official 2.3.x OpenAPI spec
 * (docs.evolutionfoundation.com.br) with compatibility fallbacks for older v2
 * releases that used flat bodies.
 */

export function configured() {
  return Boolean(config.evolution.url && config.evolution.apiKey && config.evolution.instance);
}

async function api(method, route, body) {
  const res = await fetch(`${config.evolution.url}${route}`, {
    method,
    headers: { 'content-type': 'application/json', apikey: config.evolution.apiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    /** @type {any} */
    const err = new Error(`Evolution ${method} ${route} → ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function rememberSent(out) {
  const id = out?.key?.id;
  if (id) db.seenSent(id);
}

export async function sendText(phone, text, { delay = 800 } = {}) {
  if (!text) return null;
  if (!configured()) {
    console.log(`\n[WA→] +${phone}: ${text.replace(/\n/g, ' | ')}\n`);
    return null;
  }
  try {
    const out = await api('POST', `/message/sendText/${config.evolution.instance}`, {
      number: phone,
      textMessage: { text },
      delay,
    });
    rememberSent(out);
    return out;
  } catch (err) {
    if (err.status === 400 || err.status === 422) {
      // older v2 body shape
      const out = await api('POST', `/message/sendText/${config.evolution.instance}`, {
        number: phone,
        text,
        options: { delay },
      });
      rememberSent(out);
      return out;
    }
    throw err;
  }
}

export async function sendImage(phone, imageUrl, caption = '') {
  if (!configured()) {
    console.log(`\n[WA→] +${phone}: [image] ${caption || imageUrl}\n`);
    return null;
  }
  try {
    const buf = Buffer.from(await (await fetch(imageUrl)).arrayBuffer());
    const fd = new FormData();
    fd.append('number', phone);
    fd.append('mediatype', 'image');
    fd.append('media', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
    if (caption) fd.append('caption', caption);
    const res = await fetch(`${config.evolution.url}/message/sendMedia/${config.evolution.instance}`, {
      method: 'POST',
      headers: { apikey: config.evolution.apiKey },
      body: fd,
    });
    if (!res.ok) {
      /** @type {any} */
      const err = new Error(`sendMedia → ${res.status}: ${(await res.text()).slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    const out = await res.json().catch(() => null);
    rememberSent(out);
    return out;
  } catch (err) {
    if (err.status === 400 || err.status === 422) {
      // older v2 JSON shape (media as URL)
      const out = await api('POST', `/message/sendMedia/${config.evolution.instance}`, {
        number: phone,
        mediatype: 'image',
        media: imageUrl,
        caption,
      });
      rememberSent(out);
      return out;
    }
    throw err;
  }
}

export async function fetchInstances() {
  return api('GET', '/instance/fetchInstances');
}

export async function connectionState() {
  try {
    const out = await api('GET', `/instance/connectionState/${config.evolution.instance}`);
    return out?.instance?.state || out?.state || null;
  } catch {
    return null;
  }
}

export async function createInstance(instanceName) {
  return api('POST', '/instance/create', {
    instanceName,
    qrcode: true,
    integration: 'WHATSAPP-BAILEYS',
  });
}

export async function connectInstance() {
  return api('GET', `/instance/connect/${config.evolution.instance}`);
}

export async function setWebhook(baseUrl) {
  const url = `${baseUrl.replace(/\/+$/, '')}/evolution/${config.webhookSecret}`;
  const out = await api('POST', `/webhook/set/${config.evolution.instance}`, {
    enabled: true,
    url,
    events: ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'],
  });
  return { out, url };
}
