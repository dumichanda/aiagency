# Agency Agent

AI receptionist for an escort/companionship agency. It screens **potential companions (candidates)** and **potential customers** automatically on **WhatsApp** (via Evolution API v2) **and Telegram**, sets up dates, and runs your whole operation from **Telegram**: notifications, Approve/Reject buttons, commands, and a **Mini App dashboard**.

```
WhatsApp ──► Evolution API ──► ┌────────────────────┐
                                │                    │ ──► AI classifies: candidate or customer?
Telegram ──────────────────────►│   agency-agent     │
(strangers message your bot)    │  (this project)    │ ──► AI chats & screens them
                                │                    │
Telegram ◄──────────────────────└────────────────────┘ ──► date requests + summaries
(you: buttons, commands,                                              │
 dashboard, approvals)                                               ▼
                                                     WhatsApp/Telegram reply to the person
```

**Verified working** (mock mode, no keys — see §2): candidate screening with photos → Telegram review with Approve/Reject → welcome message; customer booking flow → booking request → confirm → automatic customer confirmation; under-18 auto-reject; dashboard API with token auth; Evolution webhook over HTTP.

**Guides:** [Admin / owner manual](docs/ADMIN-GUIDE.md) · [Creator (escort) manual](docs/CREATOR-GUIDE.md) · [Client manual](docs/CLIENT-GUIDE.md) · [Platform architecture](docs/ARCHITECTURE.md)

---

## 1. What you need first (~10 minutes, in this order)

1. **Abliteration API key** (the AI model) — sign up at <https://abliteration.ai/sign-up> and copy your `ak_...` key.
2. **Telegram bot** — in Telegram, message **@BotFather** → `/newbot` → follow the prompts → copy the bot token.
3. **A Vultr account** — <https://www.vultr.com> with a payment method.

Nothing else. The WhatsApp number is linked later (step 8) with the agency phone.

## 2. Quick test on your PC (optional, no keys)

```bash
git clone https://github.com/dumichanda/aiagency.git
cd aiagency
npm install --cache .npm-cache
node scripts/simulate.js --mock --reset
node scripts/simulate.js --mock --phone 27821110001 "Hi, I saw your ad, I want to work for you"
node scripts/simulate.js --mock --phone 27821110001 "My name is Thandi"
node scripts/simulate.js --mock --phone 27821110001 "I am 23"
node scripts/simulate.js --mock --phone 27821110001 "I live in Sandton"
node scripts/simulate.js --mock --phone 27821110001 "Weekends mostly"
node scripts/simulate.js --mock --phone 27821110001 --photo https://picsum.photos/400/600?1
node scripts/simulate.js --mock --phone 27821110001 --photo https://picsum.photos/400/600?2
node scripts/simulate.js --mock --candidate-ok wa_27821110001
```

## 3. Deploy on 1984 Hosting (Iceland) — the full steps

### Step 1 — Create the server

At [1984.hosting](https://1984.hosting) → create an account and **pay in Monero** (the untraceable one; Bitcoin also accepted, no ID required either way) → order a **VPS, ~2 GB RAM**:

| Setting | Value |
|---|---|
| Product | VPS (~2 GB RAM class) |
| OS | Ubuntu 24.04 LTS |
| Payment | **Monero (XMR)** — closes the last financial link |

Note the server **IP address** and **root password**. (If 1984 offers snapshots/backups, enable them; you also keep your own `data/db.json` backups in Daily care below.)

### Step 2 — Install Docker

From PowerShell on your PC:

```powershell
ssh root@YOUR_VPS_IP
```

Then on the server:

```bash
curl -fsSL https://get.docker.com | sh
```

### Step 3 — Get the project

```bash
git clone https://github.com/dumichanda/aiagency.git
cd aiagency
```

(If your repo is private: use a [personal access token](https://github.com/settings/tokens) in the URL, or upload the folder from your PC with `scp -r agency-agent root@YOUR_VPS_IP:~`.)

### Step 4 — Configure `.env`

```bash
cp .env.example .env
nano .env
```

Fill in exactly these (leave the rest as-is):

| Line | Value |
|---|---|
| `WEBHOOK_SECRET` | long random — generate on the server with `openssl rand -hex 16` |
| `EVOLUTION_API_KEY` | long random (you invent this — it protects your Evolution API) |
| `EVOLUTION_INSTANCE` | `agency` |
| `POSTGRES_PASSWORD` | long random |
| `LLM_API_KEY` | your Abliteration `ak_...` key |
| `TELEGRAM_BOT_TOKEN` | the token from @BotFather |
| `TELEGRAM_OWNER_IDS` | leave empty for now — filled in step 6 |

The AI lines are preset for Abliteration (`LLM_BASE_URL=https://api.abliteration.ai/v1`, `LLM_MODEL=abliterated-model-large-v2`).

### Step 5 — Start everything

```bash
docker compose up -d --build
```

This starts **agency-agent + Evolution API + PostgreSQL + Redis**, all talking internally. All ports stay on `127.0.0.1` — nothing is public unless you start the tunnel (step 9).

### Step 6 — Connect your Telegram

On your phone, open your new bot in Telegram and send `/start`. It replies:

> Hi! Your chat id is **123456789**.

Now on the server:

```bash
nano .env                 # set TELEGRAM_OWNER_IDS=123456789
docker compose up -d      # restarts the agent with the new setting
```

Send `/start` again — you now see the control-room welcome (chat id, dashboard token, commands). You are the only person who can control the bot; strangers who message it get screened.

### Step 7 — Create the WhatsApp instance + webhook

```bash
docker compose exec agency-agent node scripts/setup-webhook.js http://agency-agent:3333 --create agency
```

This creates the WhatsApp instance, saves the QR to `data/qr.png`, and registers the webhook. (You can re-run this script any time to check the connection state.)

### Step 8 — Link the WhatsApp number (scan the QR)

From your PC, open the dashboard through an SSH tunnel:

```powershell
ssh -L 3333:localhost:3333 root@YOUR_VPS_IP
```

Then browse <http://localhost:3333/app> — the login token is shown by `docker compose logs agency-agent | grep token`. Open the **QR** tab and scan it with the **agency phone**: WhatsApp → Settings → Linked devices → Link a device.

The dashboard header turns **"WA connected"** when done. From this moment, every message to that WhatsApp number is answered by the AI.

### Step 9 — Mini App button (optional)

```bash
docker compose --profile miniapp up -d
docker compose logs cloudflared | grep trycloudflare    # copy the https://….trycloudflare.com URL
```

Put `MINIAPP_URL=https://….trycloudflare.com/app` into `.env`, then `docker compose up -d`. The **📱 Dashboard** button now appears in the bot's `/start` message.

### Step 10 — Test it live

1. From a **second phone** (or ask a friend), message the agency WhatsApp number: *"Hi, I saw your ad, I want to work for you"* → the AI screens → you get the candidate summary + photos + ✅/❌ buttons on Telegram.
2. Approve → the candidate gets the welcome message automatically.
3. From another number: *"Hi, I'd like to book for Saturday"* → the AI collects the details → you get the booking request → Confirm → the customer gets the date confirmation.

Done. The agent now runs 24/7: screening, booking, reminders at the daily summary time, follow-ups on quiet chats, and QR/disconnect alerts.

### Daily care

- Backups: enable the host's snapshots/backups if offered, and copy `data/db.json` (all contacts, chats, bookings) now and then: `cp data/db.json data/db.backup.json`.
- Logs: `docker compose logs -f agency-agent`.
- Update after code changes: `git pull && docker compose up -d --build`.
- Restart the stack: `docker compose restart`.
- Business behaviour (agency name, city, rates, screening fields, texts, rules, follow-up hours, daily summary time, auto-approve): edit `settings.json`, then `docker compose restart agency-agent`.

## 4. Running on your PC instead (testing / small use)

Same stack, Docker Desktop:

```bash
docker compose up -d --build
docker compose exec agency-agent node scripts/setup-webhook.js http://agency-agent:3333 --create agency
```

Or without Docker: `npm install`, `npm start`, then `node scripts/setup-webhook.js http://host.docker.internal:3333 --create agency` (`host.docker.internal`, not localhost, if Evolution stays in Docker).

## 5. The AI brain

Default: **[Abliteration](https://abliteration.ai)** — `LLM_BASE_URL=https://api.abliteration.ai/v1`, `LLM_MODEL=abliterated-model-large-v2` (the model family DeepSeek Harness runs on). Test your key any time: `docker compose exec agency-agent npm run ai:check`.

- JSON mode (the screening brain) is supported by Abliteration.
- Optional `LLM_REASONING_EFFORT=low` for faster replies.
- **Voice notes**: Abliteration is text-only → `LLM_TRANSCRIBE=0` by default (the bot asks people to type). To enable voice, set `LLM_AUDIO_BASE_URL` to a Whisper-style endpoint (OpenAI, Groq, local faster-whisper) and `LLM_TRANSCRIBE=1`.
- Alternatives (same three env vars): [Ollama](https://ollama.com) with any [abliterated model](https://ollama.com/search?q=abliterated) locally, or OpenAI / DeepSeek / Groq / LM Studio.

## 6. Daily use

| You do | The agent does |
|---|---|
| nothing | classifies every new WhatsApp/Telegram contact, screens them (18+ gate included), collects photos |
| tap **✅ Approve / ❌ Reject** on Telegram (or the dashboard) | welcomes the candidate or sends a polite goodbye |
| tap **✅ Confirm / ❌ Decline** on a booking | confirms the date to the customer on WhatsApp/Telegram, with conflict warnings already checked |
| reply to someone manually on WhatsApp Web | the AI pauses 30 minutes for that chat, then resumes |
| `/pending` `/bookings` `/roster` `/contacts` `/help` | instant lists in the bot |
| — | daily summary at `settings.dailySummaryTime`, reminders on the day of each date, one polite follow-up if a screening chat goes quiet for `followUpHours` |

Dashboard tabs: **Pending** (candidates + bookings, one-tap buttons, photos, recent chat), **Bookings**, **Roster**, **Contacts** (full profiles + conversations), **QR** (re-scan WhatsApp without the manager).

## 7. The three apps — brand: **House of Nandi**

Named for the Zulu matriarch who raised a king — *Nandi, "the sweet one."* Tagline: *"The sweet life, beautifully arranged."* AI concierge: **Naledi** (Sotho: "star").

| App | URL | Who | What it does |
|---|---|---|---|
| **Nandi Studio** (creator app) | `/girl` | your companions | live date tracking (On my way → Arrived → Session started → Ended), 🚨 **panic button** (alerts your Telegram instantly + sends her location), client reviews, earnings, calendar with time-off, plan status, **🎬 content sales** (opt-in passive income: photos + monthly feed, verified buyers only, 70% to her) |
| **Nandi** (client app) | `/client` | customers | browse the verified roster, request dates (feeds straight into the AI brain), see their bookings, review companions, **buy content** (per item or monthly feed) |
| **House of Nandi** (owner app) | `/app` | you + supervisors | approvals, live booking timelines, deposit tracking, ✓ verify buttons, membership tiers, 🚨 panic feed, earnings, **content-shop overview with 💸 mark-paid**, WhatsApp QR |

All three are **installable PWAs** with their own icon (plum & champagne-gold "V"): open the link on a phone → **Share/Add to Home Screen** → they launch full-screen like native apps, no app store involved. In Telegram, `/start` shows **Mini App buttons** for all three (needs `MINIAPP_URL`), and `/links qr` sends scannable QR codes for onboarding creators and clients in one scan.

Logins: an escort or client enters their WhatsApp number → the agent **sends a one-time code to their own WhatsApp/Telegram** → they log in. No passwords, and nobody can log in as someone else. Give supervisors the dashboard token (or add them to `TELEGRAM_OWNER_IDS`).

**🎬 Content shop (opt-in passive income):** creators opt in from their app (consent logged), set per-photo prices and/or a monthly feed price, and upload from their phone. Only **video-verified paying clients** can view — nothing public, nothing leakable. Each view is marked *"For [client] · Nandi"*, files are served from the encrypted server to logged-in buyers only, creators keep 70% (`settings.json → content`), and the money flows through the same eWallet/voucher rails with 💸 Mark paid on the dashboard. Faceless framing is the default guidance so creators stay unrecognisable back home; they can delete anything anytime.

**Safety net:** if a session is marked "started" but never "ended" (default 4 h), or "on my way" with no start (90 min), you get a Telegram watch alert. The panic button alerts instantly with her last booking + client + location.

## 8. Privacy hardening (recommended)

1. **Encrypt the database** — set `DB_PASSPHRASE` in `.env`: `data/db.json` (chats, contacts, bookings) is then AES-256-GCM encrypted and unreadable without the passphrase. Keep a copy of `.env` with your backups.
2. **Chat auto-purge** — `settings.json → privacy.chatRetentionDays` (default 30): verbatim chats older than that are deleted daily; profiles, bookings and reviews stay.
3. **Privacy-first hosting — the chosen host: [1984 Hosting](https://1984.hosting) (Iceland).** The country's veteran privacy host: adult-industry friendly, **Bitcoin and Monero accepted, no ID required** — pay in **Monero**, the untraceable one. Their ~2 GB tier (~€13–15/mo) runs the whole stack (deploy steps in §3). Hetzner Germany is the cheapest alternative (~€4.35/4 GB, card-linked); Vultr Johannesburg keeps data in SA (~$12/2 GB).

**DDoS — already solved by the architecture.** Nothing of yours is publicly exposed: WhatsApp and Telegram both work through **outbound** connections, the Evolution↔agent webhook is internal to the compose network, and every port stays on `127.0.0.1`. The only public door is the Mini App/dashboard, and it goes out through the **Cloudflare tunnel — free, unlimited Cloudflare DDoS protection** (bigger than any host's 1 Tbps offer), with your server's IP never published. Optional extras: put a free Cloudflare domain in front instead of the `trycloudflare.com` URL and enable Cloudflare Access so only your chosen logins can open the dashboard; and on the VPS run `ufw default deny incoming && ufw allow OpenSSH && ufw enable` — nothing needs inbound ports.

**Memberships, deposits, verification:**

- **Membership tiers** (`settings.json → memberships`): Pay-as-you-go 70/30 · Starter R250 75/25 · Premium R550 80/20 · Platinum R950 85/15. Set or change on a roster card in the dashboard (1 month at a time); due reminders go to you and her automatically, and her split is shown in her app.
- **Deposits** (`settings.json → deposits`): the AI asks clients for a 50% deposit (eWallet/voucher) before confirmation — the client belongs to the agency, not the escort. Tap 💸 Deposit on the booking card when it lands, then Confirm.
- **Video verification** (`settings.json → verification`): escorts get "pending verification" on approval; you or a supervisor (see [SUPERVISORS.md](SUPERVISORS.md)) do a 2-minute video ID check and tap ✓ Verify. Clients can be verified the same way from their booking card. **Only the status is stored — never ID copies.**

## 9. Data, privacy, safety

- Everything is stored locally in `data/db.json` (contacts, chats, bookings). Back it up.
- Photos stay on WhatsApp/Telegram servers; stored links can expire — the copies forwarded to your Telegram chat are the keepers.
- Never write API keys anywhere except `.env` (git-ignored).
- The 18+ gate is enforced in code, not just by the AI: any reported age under 18 ends the chat immediately and flags the contact.
- WhatsApp bans numbers that automate too aggressively. Use a warmed-up number, keep the send delay (0.8 s default), avoid mass broadcasts.
- Vultr Johannesburg keeps customer data in SA; Germany/Netherlands are strong EU-privacy alternatives.

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| `Not yet configured: …` at startup | fill the listed variables in `.env`, then `docker compose up -d` |
| `/start` replies only with a chat id | your id isn't in `TELEGRAM_OWNER_IDS` — add it, `docker compose up -d` |
| WhatsApp messages get no reply | dashboard header must say **WA connected**; if not, QR tab → re-scan; re-run the step 7 script to check the webhook |
| AI replies stop / errors | `docker compose exec agency-agent npm run ai:check`; check the Abliteration key |
| Dashboard 401 | token: `docker compose logs agency-agent \| grep token` |
| Dashboard unreachable from your PC | the SSH tunnel must stay open: `ssh -L 3333:localhost:3333 root@YOUR_VPS_IP` |
| Voice notes not understood | Abliteration is text-only → set `LLM_AUDIO_BASE_URL` to a Whisper-style endpoint + `LLM_TRANSCRIBE=1`, or keep `0` |
| Booking reminders use fuzzy dates | dates are stored as the customer said them ("Saturday"); exact-time reminders would need structured date entry |

---

MIT licence. Repo: <https://github.com/dumichanda/aiagency>. Built 5 Dec 2026 (DSH session; register D180–D182).
