# Platform architecture — how it all fits together

One Node.js service ("the agent") is the brain. Everything else connects to it. Version as of Dec 2026.

```
                          ┌─────────────────────────────────────────────────────┐
                          │                YOUR SERVER (Docker)                 │
                          │                                                     │
 WhatsApp ──webhook──►    │  Evolution API ◄── internal ──► agency-agent        │
 (agency number)          │     │   ▲                            │             │
                          │  Postgres  └──webhook──►          /app  owner    │
 Telegram ◄──polling─────►│  Redis        PostgreSQL           /girl creator  │──► Abliteration API
 (bot + strangers)        │                                     /client client │    (AI model)
                          │            cloudflared ──────────────┘             │
 People's phones          │            (outbound tunnel to Cloudflare)         │
 (creators/clients)       └─────────────────────────────────────────────────────┘
                                   public HTTPS = Cloudflare (free DDoS wall)
```

## Components

| Piece | What it is | Where |
|---|---|---|
| **agency-agent** | The brain + API + scheduler + the three web apps (`src/`, `public/`) | your server |
| **flows.js** | The state machine: classify → screen → propose → decide; check-ins; panic | inside the agent |
| **llm.js** | OpenAI-compatible AI client (Abliteration default, JSON mode) | calls out |
| **evolution.js / telegram.js / channels.js** | WhatsApp (Evolution API v2) and Telegram adapters, unified send layer | inside the agent |
| **api.js** | REST API for the three apps + dashboard (auth, check-ins, panic, reviews, time-off, earnings, memberships, deposits) | inside the agent |
| **scheduler.js** | Daily summary, date reminders, **session watch**, membership dues, screening follow-ups, chat retention | inside the agent |
| **db.js** | JSON database (`data/db.json`), **AES-256-GCM encrypted** when `DB_PASSPHRASE` is set; debounced atomic writes | your server |
| **Evolution API v2** | Keeps the WhatsApp number linked 24/7; sends webhooks, sends messages | your server (Docker) |
| **PostgreSQL + Redis** | Evolution's prerequisites | your server (Docker) |
| **cloudflared** | Outbound tunnel: the only public HTTPS door, behind Cloudflare DDoS | your server (optional profile) |

## Core flows

**A stranger messages the WhatsApp number** → Evolution webhook → `flows.receive` → AI classifies (creator/client/unknown) → screening chat (fields + photos + voice transcription) → complete? → **Telegram review** (creator) or **booking request** (client) → owner taps ✅/❌ → automatic WhatsApp/Telegram replies. Owner replying manually on WhatsApp Web pauses the AI for 30 min for that chat.

**A booking's life** `pending` → deposit (💸 button, eWallet/voucher) → `confirmed` (creator notified with her app link) → live timeline `enroute → arrived → started → ended` (creator app buttons; each is a Telegram alert) → `completed` → mutual ⭐ reviews. Watch alerts fire if "started" has no "ended" within `sessionWatch.startedHours`, or "enroute/arrived" stalls for `enrouteMinutes`. Conflicts (same-day, same-companion, time-off 🌴) are flagged on the request card.

**App logins** → phone number → agent sends a one-time code to that person's own WhatsApp/Telegram → session token (`appTokens`). Owners authenticate with the dashboard token or Telegram Mini App initData (HMAC-verified). The Evolution webhook is a secret path; all ports stay on `127.0.0.1`.

## Data model (per contact / booking)

- **contact**: `type` (candidate/customer), `stage`, `profile`, `photos[]`, `conversation[]` (auto-purged after `privacy.chatRetentionDays`), `membership {tier, paidUntil, history}`, `verified`, `timeOff[]`
- **booking**: `status`, `escortKey`, `timeline[]`, `review` (creator→client), `clientReview`, `deposit {required, receivedAt}`, `amount`, `remindedAt`
- **global**: `panics[]`, `appTokens`, `loginCodes`, `events[]` (audit log)

## Security model

Anonymous-owner chain: burner phone (WhatsApp link + Telegram) · server paid in Monero at a privacy host (1984, Iceland) · domain via Njalla · model key on a virtual card. Server side: no inbound ports, webhook secret path, encrypted database at rest, 30-day chat retention, rotated container logs, Cloudflare DDoS + optional Cloudflare Access in front of the apps. The AI chats openly and explicitly by rule (`settings.json → rules`) — clear expectations prevent disputes; the legal protection is verified 18+ creators, consent records and a legal business, not euphemism.

## Deployment options

Same `docker compose up -d --build` everywhere: **Vultr Johannesburg** (SA data, ~$12/2 GB), **Hetzner Germany** (cheapest, ~€4.35/4 GB, escort-legal country), **1984 Iceland** (invisible: Monero, no ID). Backups: host snapshots + `data/db.json` + `.env` (contains the passphrase — losing both loses the data).

## Extension points

Payments module (auto-redeem 1Voucher/Blu codes), marketing site on Cloudflare Pages (never on this server), Google Calendar sync, more instances = more WhatsApp numbers, Mini App buttons inside Telegram (`MINIAPP_URL`).
