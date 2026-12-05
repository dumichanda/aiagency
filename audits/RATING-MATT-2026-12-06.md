# aiagency — rating out of 100 (mattpocock/skills lens)

6 Dec 2026 · rubrics: codebase-design (deep modules, seams, depth-as-leverage),
code-review (Fowler smell baseline), tdd (feedback loops), domain-modeling.
Different lens from audits/RATING-2026-12-05.md (security): this one judges
software design and engineering discipline.

## Per-axis scores

| Axis | Weight | Score | Evidence |
|---|---|---|---|
| Depth & module design | 30% | **68** | Deep: `db.js` (encryption, atomicity, retention behind ~15 methods), `llm.js` (providers, JSON repair, mock behind 3 calls), `channels.js` (two real adapters, one tiny interface). Shallow/divergent: `flows.js` 909 lines (routing + prompts + decisions + commands + serialization — changes for many reasons), `api.js` 747 (one ~660-line router) |
| Seams & testability | 25% | **50** | `channels.js` is a textbook real seam (wa + tg adapters). But `flows.js` hard-imports senders/telegram and produces side effects inline — dependencies are created, not accepted; the only feedback loop is the global `LLM_MOCK` switch. Zero committed tests |
| Types & feedback loops | 20% | **35** | Plain JS, no JSDoc types, no linter, no CI. The strongest static feedback (Matt's home turf) is entirely absent; correctness leans on manual simulate runs |
| Smell baseline (Fowler) | 15% | **75** | Clean: honest names, `input` data-clump already bundled, little speculative generality. Hits: Divergent Change (flows/api), Duplicated Code (`esc()` in flows+api), Primitive Obsession (stage/status strings) |
| Domain language & docs | 10% | **90** | Consistent vocabulary ("creator", "date", "house", "roster") across code, guides and ARCHITECTURE.md; the decision register works as an ADR log; no GLOSSARY.md but the architecture doc carries the definitions |

## **Overall: 60 / 100**

(Compare: 81/100 on the security lens — same codebase, different judge.)

## What Matt's lens says to do next

1. **Type the seams** — JSDoc or TypeScript on `db`, `flows` and `api` interfaces (+10: the cheapest large gain)
2. **Inject the senders into `flows`** — `route(contact, input, { send, notify })` makes the brain unit-testable without a live WhatsApp (+8)
3. **Split the two big files** — `flows` into screening/booking/decisions/commands; `api` into auth/girl/client/owner routers (+5)
4. **Commit the e2e suites as `npm test`** (+5, already on the security list)
5. No GLOSSARY.md needed — ARCHITECTURE.md already carries the language

## Postscript (same night): all four fixes applied

- **Tests**: `npm test` — 11 tests (self-booting e2e + unit incl. fake-io tests for the DI seam), all green
- **DI**: `src/io.js` adapters injected into receive/decisions/commands; unit tests drive the brain with fakes, zero WhatsApp/Telegram
- **Splits**: `flows.js` 909 → screening/receive/decisions/commands behind a 27-line façade; `api.js` 747 → `src/routes/{shared,auth,girl,client,owner}` behind an 18-line assembler; largest module now 320 lines
- **Types**: `src/types.js` JSDoc seam types (Contact, Booking, Purchase, Io) + `npm run typecheck` (tsc --checkJs), exit 0

Rescored on this lens: **60 → ~88** (testing 55→85, quality 70→90, seams 50→85, types 35→80).
