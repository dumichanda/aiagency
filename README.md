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

**Verified working** (in mock mode, no keys needed — see *Quick test*): candidate screening with photos → Telegram review with Approve/Reject → welcome message; customer booking flow on Telegram → booking request → confirm → automatic customer confirmation; under-18 auto-reject; dashboard API with token auth; Evolution webhook over HTTP.

---

## 1. Quick test without any keys (2 minutes)

```bash
cd agency-agent
npm install --cache .npm-cache     # already done if you got this folder from the build
node scripts/simulate.js --mock --reset
node scripts/simulate.js --mock --phone 27821110001 "Hi, I saw your ad, I want to work for you"
node scripts/simulate.js --mock --phone 27821110001 "My name is Thandi"
node scripts/simulate.js --mock --phone 27821110001 "I am 23"
node scripts/simulate.js --mock --phone 27821110001 "I live in Sandton"
node scripts/simulate.js --mock --phone 27821110001 "Weekends mostly"
node scripts/simulate.js --mock --phone 27821110001 --photo https://picsum.photos/400/600?1
node scripts/simulate.js --mock --phone 27821110001 --photo https://picsum.photos/400/600?2
# → prints the Telegram review message; approve her:
node scripts/simulate.js --mock --candidate-ok wa_27821110001
```

Full server in mock mode: `$env:LLM_MOCK='1'; npm start` → dashboard at `http://localhost:3333/app`.

## 2. Configure

Copy `.env.example` to `.env` and fill it in. Everything is optional at first — the service always starts and tells you what's missing.

| Variable | What it is |
|---|---|
| `PORT` | HTTP port of this agent (default 3333) |
| `WEBHOOK_SECRET` | Secret path segment for the Evolution webhook — change it |
| `EVOLUTION_URL` | Your Evolution API base URL (`http://localhost:8080`) |
| `EVOLUTION_API_KEY` | The global key you set when installing Evolution (`AUTHENTICATION_API_KEY`) |
| `EVOLUTION_INSTANCE` | The WhatsApp instance name you create (e.g. `agency`) |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | Any OpenAI-compatible AI (see below) |
| `LLM_TRANSCRIBE` | `1` = transcribe voice notes (needs a Whisper-style endpoint), `0` = ask them to type |
| `TELEGRAM_BOT_TOKEN` | From @BotFather |
| `TELEGRAM_OWNER_IDS` | Your Telegram user id(s), comma-separated |
| `TELEGRAM_NOTIFY_CHAT_ID` | Optional: a group chat for notifications instead of your DM |
| `MINIAPP_URL` | Optional public HTTPS URL of `/app` for the Mini App button |
| `APP_TOKEN` | Optional fixed dashboard token (one is auto-generated and printed at startup) |
| `LLM_MOCK=1` | Canned AI replies for testing |

Business behaviour (agency name, city, rates, screening fields, texts, rules, follow-up hours, daily summary time, auto-approve) lives in **`settings.json`** — edit it freely, restart to apply.

## 3. The AI brain — Abliteration for the model, this agent for the brain

The AI model comes from **[Abliteration](https://abliteration.ai)** — the hosted unrestricted (abliterated) model service. It is a drop-in OpenAI-compatible API and runs the same model family that powers DeepSeek Harness itself (`abliterated-model-large-v2`).

1. Get an API key (`ak_...`) at <https://abliteration.ai/sign-up>
2. In `.env`:
   ```
   LLM_BASE_URL=https://api.abliteration.ai/v1
   LLM_API_KEY=ak-your-key
   LLM_MODEL=abliterated-model-large-v2
   ```
3. Test it any time: `npm run ai:check` — lists your models and sends one test chat through the same JSON mode the screening brain uses.

Notes:
- JSON mode (`response_format`) — which the screening brain relies on — is supported by Abliteration.
- Optional `LLM_REASONING_EFFORT=low` trades thinking depth for faster replies.
- **Voice notes**: Abliteration is text-only, so `LLM_TRANSCRIBE=0` by default (the bot asks people to type). To enable voice notes, set `LLM_AUDIO_BASE_URL` to any Whisper-style endpoint (OpenAI, Groq, a local faster-whisper server) and `LLM_TRANSCRIBE=1`.

**Alternatives** (same three env vars, any OpenAI-compatible endpoint): free and local via [Ollama](https://ollama.com) with any [abliterated model](https://ollama.com/search?q=abliterated) — `LLM_BASE_URL=http://localhost:11434/v1`, `LLM_API_KEY=ollama` — or OpenAI, DeepSeek, Groq, LM Studio. The brain wiring in this project does not change.

## 4. Run the WhatsApp stack — one Docker Compose

The project ships [docker-compose.yml](docker-compose.yml): **agency-agent + Evolution API v2 + PostgreSQL + Redis** in one stack, plus an optional Cloudflare tunnel service for public HTTPS without opening ports. Fill `.env` first (§2), then:

```bash
docker compose up -d --build
```

All ports stay on `127.0.0.1` — nothing is exposed publicly unless you start the tunnel. The Evolution manager UI is at `http://localhost:8080/manager` (sign in with `EVOLUTION_API_KEY`); on a VPS reach it through an SSH tunnel.

**Option A — this PC (Docker Desktop):** fine for trying it out; everything only runs while the PC is on.

**Option B — a Vultr VPS (recommended for 24/7 live use):** about $12/month for 2 GB (Johannesburg) or less in other regions. Steps:

1. **Create the server** at [vultr.com](https://www.vultr.com) → Deploy New Server:
   - Region: **Johannesburg** (customer data stays in SA) — or Germany/Netherlands for EU privacy
   - Plan: Cloud Compute, 2 vCPU / 2 GB (or High Frequency 2 GB)
   - OS: Ubuntu 24.04 LTS · enable **Auto Backups**
   - Note the IP address and root password
2. **Install Docker** — from PowerShell: `ssh root@YOUR_VPS_IP`, then on the server:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. **Upload the project** (PowerShell, from the `workclass-remotion` folder):
   ```powershell
   scp -r agency-agent root@YOUR_VPS_IP:~
   ```
4. **Configure and start** on the server:
   ```bash
   cd ~/agency-agent
   cp .env.example .env && nano .env   # fill: WEBHOOK_SECRET, EVOLUTION_API_KEY, POSTGRES_PASSWORD, Abliteration key, Telegram bot + owner id
   docker compose up -d --build
   ```
5. **Create the WhatsApp instance + webhook** (inside the stack):
   ```bash
   docker compose exec agency-agent node scripts/setup-webhook.js http://agency-agent:3333 --create agency
   ```
   The QR is saved to `data/qr.png` and also appears in the dashboard's QR tab.
6. **Scan the QR** with the agency phone (WhatsApp → Settings → Linked devices → Link a device) — easiest from the dashboard QR tab (step 7), or open `data/qr.png`.
7. **Open the dashboard** from your PC:
   ```powershell
   ssh -L 3333:localhost:3333 root@YOUR_VPS_IP
   # then browse http://localhost:3333/app  (token: docker compose logs agency-agent)
   ```
8. **Mini App button (optional):**
   ```bash
   docker compose --profile miniapp up -d
   docker compose logs cloudflared | grep trycloudflare   # copy the https://….trycloudflare.com URL
   ```
   Put `MINIAPP_URL=https://….trycloudflare.com/app` into `.env`, then `docker compose up -d` again.

VPS housekeeping: Vultr auto-backups plus an occasional `cp data/db.json data/db.backup.json`; update with `docker compose up -d --build` after changes; logs with `docker compose logs -f agency-agent`. A number that never sleeps also means far fewer WhatsApp QR re-scans.

## 5. Create the Telegram bot

1. In Telegram, message **@BotFather** → `/newbot` → follow the prompts → copy the token into `TELEGRAM_BOT_TOKEN`.
2. Start the agent (`npm start`), then message your bot `/start`. It replies with **your chat id** — put it in `TELEGRAM_OWNER_IDS` and restart. Done: you are the only person who can control it (strangers who message the bot get screened instead).

## 6. Go live

- **VPS (Option B):** the stack is already running — just run step 5 above (`docker compose exec agency-agent node scripts/setup-webhook.js http://agency-agent:3333 --create agency`).
- **This PC (Option A):** after `docker compose up -d --build`, everything already talks inside the stack. If you instead run the agent on the host (`npm start`) while Evolution stays in Docker, point the webhook at the Docker host:
  ```bash
  node scripts/setup-webhook.js http://host.docker.internal:3333 --create agency
  ```
  (`host.docker.internal`, not localhost, because Evolution runs inside Docker.)
- The script creates the instance if needed, saves the QR to `data/qr.png`, checks the connection state, and registers the webhook `…/evolution/<WEBHOOK_SECRET>`.
- Keep the agent running: on a VPS the compose stack handles it (`restart: always`); on the PC keep the terminal open or use `npx pm2 start src/index.js --name agency-agent`.

## 7. Telegram Mini App (optional, needs HTTPS)

Telegram requires an HTTPS URL for Mini Apps. Free option:

```bash
cloudflared tunnel --url http://localhost:3333
# copy the printed https://xxxx.trycloudflare.com
```

Put `MINIAPP_URL=https://xxxx.trycloudflare.com/app` in `.env`, restart, and `/start` in the bot shows a **📱 Dashboard** button. The dashboard also always works in a normal browser at `http://localhost:3333/app` with the token printed at startup. Tabs: **Pending** (candidates + bookings with one-tap buttons, photos, recent chat), **Bookings**, **Roster**, **Contacts** (full profiles + conversations), **QR** (re-scan WhatsApp without opening the manager).

## 8. Daily use

| You do | The agent does |
|---|---|
| nothing | classifies every new WhatsApp/Telegram contact, screens them (18+ gate included), collects photos |
| tap **✅ Approve / ❌ Reject** on Telegram (or in the dashboard) | welcomes the candidate or sends a polite goodbye |
| tap **✅ Confirm / ❌ Decline** on a booking | confirms the date to the customer on WhatsApp/Telegram, with conflict warnings already checked |
| reply to someone manually on WhatsApp Web | the AI pauses 30 minutes for that chat, then resumes |
| `/pending` `/bookings` `/roster` `/contacts` `/help` | instant lists in the bot |
| — | daily summary at `settings.dailySummaryTime`, reminders on the day of each date, one polite follow-up if a screening chat goes quiet for `followUpHours` |

## 9. Data, privacy, safety

- Everything is stored locally in `data/db.json` (contacts, chats, bookings). Back that file up.
- Photos stay on WhatsApp/Telegram servers; the links the agent stores can expire — the forwarded copies in your Telegram chat are the keeper.
- Never write API keys anywhere except `.env` (git-ignored).
- The 18+ gate is enforced in code, not just by the AI: any reported age under 18 ends the chat immediately and flags the contact.
- WhatsApp bans numbers that automate too aggressively. Use a warmed-up number, keep the send delay (0.8 s default), and avoid mass broadcasts from this tool.

## 10. Troubleshooting

| Symptom | Fix |
|---|---|
| "Not yet configured: …" at startup | fill the listed variables in `.env`, restart |
| WhatsApp messages get no reply | check `connection state` in the dashboard header; re-scan QR (QR tab); verify the webhook with `node scripts/setup-webhook.js http://host.docker.internal:3333` |
| AI replies stop / errors | check the AI endpoint (`curl …/v1/models`), model name, key; mock mode (`LLM_MOCK=1`) isolates the rest |
| Dashboard 401 | token is printed at startup and shown by the bot on `/start` |
| Voice notes not understood | Abliteration is text-only → set `LLM_AUDIO_BASE_URL` to a Whisper-style endpoint + `LLM_TRANSCRIBE=1`, or keep `0` and the bot asks people to type |
| Booking reminders use fuzzy dates | dates are stored as the customer said them ("Saturday"); exact-time reminders would need structured date entry |

MIT licence. Built for `workclass-remotion\agency-agent` on 5 Dec 2026.
