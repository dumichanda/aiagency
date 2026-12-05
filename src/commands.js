/**
 * Control room: Telegram commands, inline-button callbacks, and the data
 * serializers used by the dashboard API.
 */
import { config, settings } from './config.js';
import { db, save } from './db.js';
import * as tg from './telegram.js';
import * as ch from './channels.js';
import { defaultIo } from './io.js';
import { esc, nowIso, todayStr } from './util.js';
import { decideContact, decideBooking } from './decisions.js';
import { sendReply } from './receive.js';

export async function handleCallback(data, io = defaultIo) {
  const [scope, action, id] = String(data).split(':');
  if (scope === 'cand') {
    await decideContact(id, action === 'ok' ? 'approve' : 'reject', 'telegram', io);
    return action === 'ok' ? 'Approved ✅' : 'Rejected ❌';
  }
  if (scope === 'book') {
    await decideBooking(id, action === 'ok' ? 'confirm' : 'decline', 'telegram', io);
    return action === 'ok' ? 'Booking confirmed ✅' : 'Booking declined ❌';
  }
  if (scope === 'ver') {
    const c = db.contact(id);
    if (!c) throw new Error('unknown contact ' + id);
    c.verified = { status: 'verified', at: nowIso(), by: 'telegram' };
    save();
    try {
      await io.send(c, "You're video-verified ✅ Thank you!");
    } catch {}
    return 'Verified ✅';
  }
  throw new Error('unknown callback ' + data);
}

export async function handleCommand(cmd, msg) {
  const help = [
    '🤖 <b>House of Nandi — control room</b>',
    '/pending — candidates &amp; bookings waiting on you',
    '/bookings — all bookings',
    '/roster — approved companions',
    '/contacts — recent contacts',
    '/links — app links (/links qr for scannable QR codes)',
    '/help — this list',
  ].join('\n');
  switch (cmd) {
    case 'start': {
      const token = db.state.meta?.appToken || '(run npm start first)';
      let opts = { parse_mode: 'HTML' };
      const base = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '') : `http://localhost:${config.port}`;
      if (config.miniAppUrl) {
        opts = {
          parse_mode: 'HTML',
          ...tg.webAppButtons([
            ['📱 Dashboard', `${base}/app`],
            ['💜 Nandi Studio (creator app)', `${base}/girl`],
            ['👥 Nandi (client app)', `${base}/client`],
          ]),
        };
      }
      return tg.sendMessage(
        msg.chat.id,
        `Your chat id: <code>${msg.chat.id}</code>\nDashboard: <code>http://localhost:${config.port}/app</code> (token: <code>${token}</code>)\n\n${help}`,
        opts,
      );
    }
    case 'links': {
      const base = config.miniAppUrl ? config.miniAppUrl.replace(/\/app$/, '') : `http://localhost:${config.port}`;
      const urls = [
        ['Dashboard (owner)', `${base}/app`],
        ['Nandi Studio (creator app)', `${base}/girl`],
        ['Nandi (client app)', `${base}/client`],
      ];
      if (/\bqr\b/i.test(msg.text || '')) {
        const QRCode = (await import('qrcode')).default;
        for (const [name, url] of urls) {
          const buf = await QRCode.toBuffer(url, { width: 512, margin: 2, color: { dark: '#2a1f31', light: '#ffffff' } });
          await tg.sendPhotoBuffer(msg.chat.id, buf, `${name}\n${url}`);
        }
        return;
      }
      return tg.sendMessage(
        msg.chat.id,
        urls.map(([n, u]) => `${n}:\n${u}`).join('\n\n') + '\n\nTip: <code>/links qr</code> sends scannable QR codes.',
        { parse_mode: 'HTML' },
      );
    }
    case 'help':
      return tg.sendMessage(msg.chat.id, help, { parse_mode: 'HTML' });
    case 'pending': {
      const { candidates, bookings } = pendingData();
      const parts = [];
      parts.push(
        candidates.length
          ? `<b>🆕 Candidates (${candidates.length})</b>\n` +
              candidates
                .map((c) => `• <b>${esc(c.profile?.name || '?')}</b> (${esc(c.profile?.age ?? '?')}, ${esc(c.profile?.city || '?')}) — ${esc(ch.contactLabel(c))}`)
                .join('\n')
          : 'No candidates waiting.',
      );
      parts.push(
        bookings.length
          ? `<b>📅 Bookings (${bookings.length})</b>\n` +
              bookings.map((b) => `• <code>${esc(b.id)}</code> ${esc(b.customerName)} — ${esc(b.date)} ${esc(b.time)} (${esc(b.companion)})`).join('\n')
          : 'No bookings waiting.',
      );
      return tg.sendMessage(msg.chat.id, parts.join('\n\n'), { parse_mode: 'HTML' });
    }
    case 'bookings': {
      const all = db.bookings().slice(0, 20);
      if (!all.length) return tg.sendMessage(msg.chat.id, 'No bookings yet.');
      return tg.sendMessage(
        msg.chat.id,
        all
          .map((b) => `${b.status === 'confirmed' ? '✅' : b.status === 'pending' ? '⏳' : '❌'} <code>${esc(b.id)}</code> ${esc(b.customerName)} — ${esc(b.date)} ${esc(b.time)} · ${esc(b.companion)} · ${esc(b.location)}`)
          .join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    case 'roster': {
      const roster = db.contacts().filter((c) => c.rosterActive && c.stage === 'active');
      if (!roster.length) return tg.sendMessage(msg.chat.id, 'Roster is empty — approve a candidate first.');
      return tg.sendMessage(
        msg.chat.id,
        roster.map((c) => `💜 <b>${esc(c.profile?.name || '?')}</b> (${esc(c.profile?.city || '?')}) · ${esc(c.profile?.availability || '?')} · ${esc(ch.contactLabel(c))}`).join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    case 'contacts': {
      const recent = [...db.contacts()].sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))).slice(0, 10);
      if (!recent.length) return tg.sendMessage(msg.chat.id, 'No contacts yet.');
      return tg.sendMessage(
        msg.chat.id,
        recent.map((c) => `• <b>${esc(c.profile?.name || c.pushName || '?')}</b> ${c.type || '?'} / ${c.stage} · ${esc(ch.contactLabel(c))}`).join('\n'),
        { parse_mode: 'HTML' },
      );
    }
    default:
      return tg.sendMessage(msg.chat.id, 'Unknown command.\n\n' + help, { parse_mode: 'HTML' });
  }
}

/* ── data for the API/dashboard ────────────────────────────────── */

export function pendingData() {
  return {
    candidates: db.contacts().filter((c) => c.stage === 'awaiting_decision'),
    bookings: db.bookings({ status: 'pending' }),
  };
}

export async function serializeContact(c) {
  const photos = await Promise.all((c.photos || []).map((p) => ch.photoHttpUrl(p)));
  return {
    key: c.key,
    channel: c.channel,
    label: ch.contactLabel(c),
    pushName: c.pushName,
    type: c.type,
    stage: c.stage,
    profile: c.profile || {},
    photos,
    createdAt: c.createdAt,
    lastInboundAt: c.lastInboundAt,
    lastOutboundAt: c.lastOutboundAt,
    notes: c.notes || [],
    decision: c.decision,
    rosterActive: c.rosterActive,
    membership: c.membership || { tier: 'payg', paidUntil: null, history: [] },
    verified: c.verified || null,
    timeOff: c.timeOff || [],
    conversation: (c.conversation || []).slice(-50),
  };
}

export function serializeBooking(b) {
  const client = db.contact(b.customerKey);
  return { ...b, clientVerified: client?.verified?.status === 'verified' || null };
}
