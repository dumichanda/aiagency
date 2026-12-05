# House of Nandi — admin guide

You run everything from **Telegram** and the **dashboard**. You never have to meet anyone. This is your manual.

## Your two control surfaces

1. **The Telegram bot** — everything urgent comes here: approvals, bookings, alerts, the panic button. Commands: `/pending` `/bookings` `/roster` `/contacts` `/help`.
2. **The dashboard** — `http://localhost:3333/app` (or your tunnel URL). Tabs: **Pending** (candidates + bookings), **Bookings** (live timelines), **Roster**, **Earnings**, **🚨 Panic**, **Contacts**, **QR**. Login token: shown at startup or via `/start` in the bot.

Supervisors get the same dashboard (share the token) or can be added as extra owners in `TELEGRAM_OWNER_IDS`. Their job description is in `SUPERVISORS.md`.

## Workflow 1 — a new creator joins

1. She messages the agency WhatsApp/Telegram number (or a supervisor recruits her from the ad sites). The AI screens her: name, **age (under 18 auto-rejects)**, city, availability, 2 photos.
2. You get the summary + photos on Telegram with **✅ Approve / ❌ Reject**. Approve → she's welcomed and goes to "verification pending".
3. A supervisor does the **2-minute video ID check** → tap **✓ Verify** on her Roster card. *(Only the verified status is stored — never ID photos.)*
4. Set her plan on the Roster card (**payg / starter / premium / platinum**). She pays by eWallet or voucher code sent on WhatsApp — when it lands, set the tier (1 month at a time).
5. Done. She logs into **Nandi Studio** at `/girl` with her WhatsApp number (send her the link, or `/links qr` in Telegram gives you a scannable QR code).

## Workflow 4 — content sales (passive income for creators)

1. She opts in on the **Content** tab in her app (consent is logged, she can pause anytime) and uploads photos with prices — or sets a monthly feed price.
2. A client buys an item or subscribes to her feed in the **Nandi** client app → you get a 🎬 alert.
3. The client pays by eWallet/voucher as usual → tap **💸 Mark paid** on the dashboard's **Content** tab.
4. Both sides are notified automatically; she sees her 70% accumulating in her app's Content tab; the totals roll up in your dashboard.

## Workflow 2 — a client books a date

1. Client messages WhatsApp/Telegram or uses the client app → the AI collects name, date, time, duration, location, budget.
2. You get the **booking request** on Telegram/dashboard with: client verified?, companion match, conflicts (same-day bookings, her time-off 🌴), deposit note.
3. **💸 Deposit** — tell the client the eWallet/voucher details (the AI already asked them for it); tap Deposit when it lands. *Clients pay the agency — that's what keeps them yours.*
4. **✅ Confirm** — both sides are notified automatically; the creator gets her date + app link.
5. Watch the check-ins arrive: 🚗 on her way → 📍 arrived → ▶️ session started → ✅ session ended. If "started" never gets an "ended" (4h) or she's stuck "on my way" (90 min), you get a watch alert.
6. After the date: she reviews the client in her app (you see ⭐ on the booking card), the client can review her.

## Workflow 3 — panic

🚨🚨🚨 lands on Telegram: **who, her current client, the venue, her GPS location.** Call her first, then the supervisor. Every panic is kept in the dashboard's Panic tab.

## Money

- **Deposits** (50% default) come to you by eWallet/voucher before you confirm a booking.
- **Memberships**: payg 70/30 · Starter R250 75/25 · Premium R550 80/20 · Platinum R950 85/15. Due reminders go to you and her automatically 3 days before expiry.
- **Earnings** tab totals completed dates per creator (amounts parsed from the stated budget — correct them on the booking if needed).

## Things the system does without you

- Classifies and screens every new contact, 24/7, in their own language
- Under-18 auto-reject; manual-takeover pause (30 min) when you reply on WhatsApp Web yourself
- Daily summary at `settings.dailySummaryTime`; day-of-date reminders
- One polite follow-up if a screening chat goes quiet
- WhatsApp-disconnect alerts; QR re-scan from the dashboard's QR tab
- **Chat auto-purge** (30 days) and **encrypted database** — keep `DB_PASSPHRASE` (in `.env`) and backups of `data/db.json` safe

## Weekly rhythm (suggested)

- Skim Roster: expired plans? unverified creators?
- Skim Earnings + Panic tabs
- Copy `data/db.json` somewhere safe (plus your Vultr/1984 snapshots)
- Ask supervisors for 2 fresh photos per creator (the AI collects them on WhatsApp too)
