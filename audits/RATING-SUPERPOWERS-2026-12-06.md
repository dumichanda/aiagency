# aiagency — rating out of 100 (obra/superpowers lens)

6 Dec 2026 · rubrics: verification-before-completion (the Iron Law), requesting-code-review,
test-driven-development, systematic-debugging, brainstorming/writing-plans,
finishing-a-development-branch. This lens judges **process and verification
culture**, not the artifact. Third lens after security (81) and design (~88).

Fresh evidence for this review (the Iron Law): `npm test` → 11 pass / 0 fail;
`npm run typecheck` → exit 0; commit history `765c162` back to `621d778`.

## Per-axis scores

| Axis | Weight | Score | Evidence |
|---|---|---|---|
| Verification before completion | 30% | **75** | Strong now: self-booting e2e, fresh test runs quoted with counts, mock-mode culture, audits/ with reproducible artifacts. Weak: no red-green habit — the brute-force fix (6071867) shipped before its regression test existed (765c162); early-phase claims (platform build d63b9bd) rested on throwaway scripts, not committed tests |
| Independent review discipline | 25% | **55** | Three external reviews happened (taste-skill 1d8acb1, code-review-skills 6071867, mattpocock 25a2d80) — but all user-directed, none routine; no reviewer-per-feature; everything commits straight to main (no branches, no PR gate, `finishing-a-development-branch` never applies) |
| Test-driven development | 20% | **55** | The engineering pass (765c162) was genuinely test-first: the suite was written green against the old code, then the refactor ran under it. But features (content shop 9f66eb0, platform d63b9bd) were built first and tested after — verification, not TDD |
| Requirements / brainstorming | 15% | **85** | The strongest axis: the user explicitly required plan discussion first; every scope change went through structured Q&A (approval model, provider, hosting, brand, content shop), decisions are registered (D180–D188), and the guides document requirements per audience |
| Process artifacts & debugging | 10% | **80** | Register = ADR trail; audits/ holds dated evidence; bugs were diagnosed methodically (EPIPE, CRLF anchors, arg-parser) though without the formal hypothesis loop of systematic-debugging |

## **Overall: 68 / 100**

The story this lens tells: a project that *converged* on superpowers discipline late. The last two passes (tests, evidence, ratings with reproducible checkers) are exactly the culture; the middle of the history shipped features on throwaway verification.

## What superpowers would change next

1. **Red-green from now on**: every bug fix gets a failing test first (write → red → fix → green). The brute-force e2e proves the value: it would have caught the vulnerability before it shipped if it had existed a day earlier (+8)
2. **Review before main**: even solo — branch per feature, run the code-reviewer template against the diff, merge only on clean findings. The three external reviews show how much this finds (+7)
3. **Tests before features**: the content shop could have been built against its e2e (it now has one) — the platform pass proved the pattern works (+5)

 ceiling on this lens ≈ **88** with those three habits.
