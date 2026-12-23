# PRD: Admin dashboard — active challenge accounts

Requested 2026-12-14 by Anthony: "can we track on the admin dashboard the number of active challenge accounts as well".

## Goal
Show, on the admin Desk (`/admin`), how many challenge accounts are currently live in the evaluation, next to the existing stats.

## Status model (from code)
- `challenges.stage`: `evaluation` | `funded` (a funded account is a new row created on claim approval).
- `challenges.status`: `active` | `passed` | `wounded` (`wounded` = breached / failed).
- `challenges.lifecycle`: `active` | `dormant` | `archived` (archived = terminal; challenge accounts never expire, so there is no "expired" status).
- `challenges.tier`: `demo` | `squire` | `knight` | `paladin` | `ascended`.

## Definition
**Active challenge account** = `stage = evaluation` AND `status = active` AND `lifecycle <> archived` AND `tier <> demo`.
Demo accounts are practice, not challenges, so they are counted separately.

## Scope
1. `GET /admin/overview` gains `challenges`:
   - `active`: the headline count above.
   - `activeByTier`: that count split by tier (squire, knight, paladin, ascended).
   - `passed`: evaluation, non-demo, `status = passed` (passed, awaiting or through graduation).
   - `failed`: evaluation, non-demo, `status = wounded`.
   - `fundedActive`: `stage = funded`, non-demo, `status = active`, not archived (same rule as public `/stats`).
   - `demoActive`: demo, `status = active`, not archived.
   - Counts only; no wallets, emails or ids.
2. Admin Desk shows a stat tile "Active challenges" as the first tile in the stats grid, plus one line with the tier split and the passed / failed / funded / demo context counts.
3. Tests: unit test for the counting function; HTTP test that `/admin/overview` returns the counts and still requires admin auth.
4. No migration, no flag changes, no payouts fields.

## Tasks
- T1 PRD (this file).
- T2 API: `challengeCounts()` in `transparency.ts`, wired into `/admin/overview`.
- T3 Web: tile + context line in `Admin.tsx`.
- T4 Tests, full suite, typecheck, web build.
- T5 Push branch `cursor/admin-active-challenges` (from live 346e5fd). Deploy only on "Deploy".
