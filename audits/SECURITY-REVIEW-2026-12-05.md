# Security & code review — agency-agent (aiagency)

Reviewed 5–6 Dec 2026 with the JeremyMorgan/code-review-skills rubrics
(authentication-flow-review, input-validation, authorization-implementation,
secrets-management-audit, file-handling-business-logic, api-and-infrastructure),
scope: `src/`, `scripts/`, `public/`.

## Findings and resolutions

| # | Severity | Finding | Evidence | Resolution |
|---|---|---|---|---|
| 1 | **High** | Login brute-force window: 4-digit one-time code with unlimited attempts (`/api/auth/login`) | `src/api.js` `r.post('/auth/login')` | **Fixed**: 5 wrong attempts invalidate the code; `/api/auth/code` resend throttled to 1/minute (429). Verified live: 5 wrong → correct code rejected |
| 2 | **Medium** | Session tokens never expire (`appTokens`) | `src/api.js` `session()` | **Fixed**: 30-day TTL, expired tokens deleted on use |
| 3 | **Medium** | Unhandled async rejection in a route could crash the 24/7 process (Node ≥15 default) | e.g. `/api/me` photos `Promise.all` | **Fixed**: `unhandledRejection`/`uncaughtException` handlers in `src/index.js` log instead of dying |
| 4 | Low | `/api/auth/code` reveals whether a number is registered (404 vs 403) | `src/api.js` | Accepted: codes go to the number's own WhatsApp/Telegram; no secret leaks |
| 5 | Low | Error handler returns raw `err.message` | `src/webhook.js` | Accepted for MVP: API is auth-gated; no stack traces |
| 6 | Low | No security headers (CSP etc.) on HTML routes | `src/webhook.js` | Noted; apps are same-origin + token-gated; add helmet if the site goes public |

## Checklist diff (by rubric)

- **Auth**: code delivery to verified channel ✓, one-time codes ✓ (deleted on use), 15-min code TTL ✓, brute-force ✓ (fixed), session TTL ✓ (fixed), initData HMAC ✓, no passwords (N/A), JWT (N/A), cookies/CSRF (N/A — header tokens).
- **AuthZ**: deny-by-default per-route guards ✓, ownership checks on check-ins/reviews/media ✓, mass-assignment guarded (tier validated against settings) ✓, role never trusted from client ✓.
- **Input validation**: JSON body limit ✓, base64 upload capped ~10 MB ✓, ext sanitized ✓, path traversal safe (ids/exts from DB, not request) ✓, XSS escaped (`esc()` in all three apps + Telegram HTML) ✓, no SQL/NoSQL (JSON store, N/A), no child_process in src ✓.
- **Secrets**: none hardcoded ✓, `.env` git-ignored ✓, tokens masked at startup ✓, no keys in logs ✓.
- **File handling**: uploads confined to `data/content` ✓, delete-on-item-delete ✓, authenticated media serving (403 non-buyers) ✓, `cache-control: no-store` ✓.
- **Resilience**: webhook 200-then-process ✓, debounced atomic DB writes ✓, crash guards ✓ (fixed).

## Risk score: 3/10 (was 6/10 before fixes 1–3)

Top remaining hardening ideas: helmet/CSP when a public marketing page lands, panic-endpoint throttle, automated voucher-redemption audit when payments automate, dependency audit in CI.
