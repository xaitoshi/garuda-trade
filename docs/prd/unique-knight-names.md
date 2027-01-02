# PRD: unique knight name suggestions

Version 1.0 · 2027-01-02 · Owner: Anthony (garuda.markets) · Status: built on `cursor/unique-knight-names-abb8`, not deployed

## 1. Problem

Checkout and claim suggest a knight name. Two traders were both offered **Nightowl**. Many accounts are **Sir Unnamed**.

The checkout field (`packages/web/src/pages/Challenges.tsx`) starts from `randomKnightName()` in `packages/web/src/lib/knight.ts`. That picker draws from ten hardcoded names with `Math.random()` and never looks at existing accounts. The Roll button uses the same list. An empty name is stored as `Sir Unnamed` in `ChallengeService.build`. `/claim` sends no name, so the account is called `Squire`.

## 2. Goal

Every new suggestion is unused by any existing challenge or knight, and two people checking out at the same time do not see the same suggestion. A custom name that is taken is reported, with an alternative. Existing account names are left as they are.

## 3. Design

- **Server is the source of truth.** `GET /knights/suggest-name` returns one unused name and holds it for 30 minutes. `GET /knights/name-available?name=` says whether a typed name is free and, if not, offers an alternative. Both are public and rate-limited by IP so the checkout can fill the field before sign-in.
- **Taken** means the case-insensitive name is already on a challenge, on a live checkout quote (`pending` or `paid`), or on an unexpired hold. Revive keeps the old knight name; that path does not ask for a new one.
- **Pool.** Titles, adjectives and nouns combine into well over a thousand names, each at most 24 characters. The original ten names stay in the pool. If every combination is taken, a number suffix is added (`Amber Owl 2`). `Sir Unnamed` is never generated.
- **Holds.** Table `knight_name_holds` with primary key `name_key` (lowercased name). Inserting a hold is the concurrent reservation: the second caller loses the insert and picks another name. Expired holds are deleted when a name is suggested or checked. There is no per-tick write.
- **Quote.** A paid quote with a taken custom name fails with 409 `knight_name_taken` and `{ alternative }`. A free quote name is reserved for that wallet.
- **Fulfillment and claim.** After payment, or when a free claim opens, the server checks the name again. A collision is re-rolled to a new unique name so a paid order still opens. An empty or `Sir Unnamed` name is replaced with a unique generated name. `/claim` with no name gets a unique generated name instead of `Squire`.
- **Custom names on the checkout.** Typing a taken name shows that it is taken and a button to use the alternative. Pay and Claim stay blocked until the name is free.
- **Existing accounts.** Names already stored, including duplicates and `Sir Unnamed`, are not rewritten. A unique index on `challenges.knight` is not added: live data already has duplicates, and a revive opens a new row with the same knight name.
- **Demo and other creates with no name.** `ChallengeService.create` assigns a unique generated name instead of `Sir Unnamed`. An explicit name from tests or `POST /challenges` is kept, so existing callers stay valid.

## 4. API

| Route | Behaviour |
| --- | --- |
| `GET /knights/suggest-name` | `{ name, expiresAt }`. Holds the name. Optional `holder` query (wallet or client id) so a re-roll releases that holder's previous suggestion. |
| `GET /knights/name-available?name=` | `{ name, available, alternative? }`. |
| `POST /purchases/challenge` | Taken `knightName` → 409 `knight_name_taken`. |
| `POST /claim/prepare`, `POST /claim/redeem` | Taken `knight` → 409 `knight_name_taken`. Missing name → unique generated name. |

## 5. Migration

`packages/db/migrations/040_knight_name_holds.sql` creates `knight_name_holds` only. No rewrite of `challenges`. Safe on a database that already has duplicate knight names.

## 6. Tests

- Many suggestions in a row are all different and none match an existing challenge name.
- Two concurrent suggestions never return the same name.
- A custom name that is taken is reported with an alternative; a free custom name is accepted.
- An account opened with no name is not `Sir Unnamed`.
- Migration applies on a database that already has two challenges named `Nightowl`.

## 7. Out of scope

Renaming existing accounts. Changing live-money flags. Deploy.
