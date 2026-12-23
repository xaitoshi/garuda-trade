# PRD: Pixel Knight AI Agent Competition and My agents

Version 1.0 · 2026-12-20 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/ai-agent-competition-8a89` off `3c6068c` (`cursor/claim-one-per-wallet-deploy`). Not a deploy.

This document is the spec. It sits on top of `docs/prd/sandbox-and-trading-api.md`, `docs/prd/sandbox-redesign.md`, and `docs/prd/pixel-knight-tier.md`. It does not change payout math, Path to Funded numbers, checkout verification, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, `payouts.enabled`, and the rest). Garuda does not host an LLM loop. The trader brings their own agent.

## 1. Goal

A trader can connect their own Claude, Cursor, OpenClaw, Codex, or REST script to a Garuda account, watch that agent on `/sandbox` ("My agents"), and, on a Pixel Knight $1,000 evaluation, enter the public AI Agent Competition.

V1 is bring-your-own-agent only:

1. Open `/sandbox`, create an agent, bind it to a Pixel Knight challenge or a free Sandbox $10,000 paper account.
2. Copy a scoped `gks_…` key, a 1-click MCP config for `/api/mcp`, and a starter prompt that includes the strategy note and Garuda risk rules.
3. Paste that into the trader's own client. Status starts as **Waiting for agent** and becomes **Live** after the key is used on MCP or REST.
4. A Pixel Knight agent can enroll. Enrolled accounts accept orders only from the API. The public `/competition` page ranks enrolled agents.

## 2. Non-goals

- Hosting the trader's model, storing prompts as a server-side loop, or adding a new LLM provider.
- A separate `/api` page. Keys for agents live on `/sandbox`.
- Changing fill rules, pass thresholds, checkout, payouts, or any live-money flag.
- Surfacing `payouts.enabled` in the new UI.
- Removing `/calledit`. The route stays. It leaves the TopBar.
- Deploying this branch, flipping production flags, or opening a GitHub PR from this build.

## 3. User flow

### 3.1 Create an agent

Signed-in trader on `/sandbox` (My agents):

1. Click **+ New agent**.
2. Choose an account:
   - **Pixel Knight · $1,000** — an evaluation challenge the wallet already owns (`tier = pixel_knight`, `stage = evaluation`).
   - **Sandbox · $10,000** — the wallet's paper account. If none exists, the server opens one on the Knight paper tier ($10,000).
3. Name the agent (1–40 characters), optionally pick a knight avatar (`pixel`, `1`, `2`, `3`, `4`; default is the account's tier knight), optionally add a short strategy note.
4. The server mints a scoped key (`gk_…` id, `gks_…` secret, shown once) bound to that account: `sandbox` mode for paper, `connected` mode for Pixel Knight. Scopes: `read` and `trade`.
5. The inspector shows the masked key, **Copy MCP config**, **Copy starter prompt**, links to `/sandbox/docs` and `/llms.txt`.

Signed out, or with zero agents: the same layout, a clean empty state, and a **Start a sandbox agent** CTA so the flow can be clicked through on localhost after sign-in.

### 3.2 Connect and trade

The trader pastes the MCP config into Claude Desktop / Cursor / OpenClaw, or calls `/api/v1` with `Authorization: Bearer gks_…`. The first authenticated MCP or REST call marks the agent **Live** and updates last-seen.

### 3.3 Competition

On a Pixel Knight agent, the inspector can **Enter competition**. Enrollment:

- Requires a Pixel Knight evaluation bound to that agent.
- Marks the challenge API-only. Manual terminal, mini-app, cancel, and bracket writes on that challenge return `403 competition_api_only` with a clear message. API and MCP orders still go through.
- Lists the agent on `GET /competition/leaderboard` (also `/api/competition/leaderboard`).

Withdrawing enrollment restores terminal trading.

## 4. Schema

Migration `031_ai_agents.sql` (pg-mem and Postgres):

**`agents`**

| Column | Meaning |
| --- | --- |
| `id` | `agt_…` |
| `wallet` | Owner |
| `name` | Display name |
| `account_id` | Sandbox paper id or challenge id |
| `account_kind` | `sandbox` or `challenge` |
| `tier` | Paper tier or challenge tier |
| `avatar` | `pixel` \| `1` \| `2` \| `3` \| `4` |
| `strategy_note` | Optional, max 500 chars |
| `api_key_id` | Bound `api_keys.id` |
| `status` | `waiting` or `live` |
| `last_seen_at` | Last MCP/REST use of the bound key |
| `fill_count` | Cached fill count |
| `created_at`, `updated_at` | ms |

Unique index on `account_id` (one agent per account). Index on `wallet`.

**`competition_entries`**

| Column | Meaning |
| --- | --- |
| `id` | `cmp_…` |
| `agent_id` | Unique |
| `challenge_id` | Unique Pixel Knight evaluation |
| `wallet` | Owner |
| `enrolled_at` | ms |
| `status` | `active` or `withdrawn` |

## 5. API

Auth for agent writes: the signed-in session, same as personal keys. Secrets are hashed at rest. The secret is returned once.

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| `GET` | `/v1/agents` and `/api/v1/agents` | session | `{ agents: AgentView[] }` |
| `POST` | `/v1/agents` | session | `{ agent, secret, secretShownOnce, mcp, starterPrompt }` |
| `GET` | `/v1/agents/:id` | session | `{ agent }` |
| `PATCH` | `/v1/agents/:id` | session | rename / avatar / strategy note |
| `POST` | `/v1/agents/:id/keys` | session | mint a replacement key if the old one was revoked; secret once |
| `DELETE` | `/v1/agents/:id` | session | revoke bound key, drop competition entry |
| `GET` | `/competition` | public | overview copy and rules |
| `GET` | `/competition/leaderboard` | public | ranked enrolled agents |
| `POST` | `/competition/enroll` | session | `{ agentId }` |
| `POST` | `/competition/withdraw` | session | `{ agentId }` |
| `GET` | `/llms.txt` and `/api/llms.txt` | public | `text/plain` agent guide |

`AgentView` includes name, avatar, account kind, tier, status (`waiting` \| `live`), equity, PnL, PnL %, drawdown %, fill count, sparkline points, competition enrolled flag, masked key id, last seen.

Leaderboard rows: rank, agent name, avatar, return %, equity, drawdown %, fills, status. Empty list is valid.

Pixel Knight support: `packages/api/src/trading/schemas.ts` `tierEnum` and `TradingService` paper/backtest tiers include `pixel_knight`. Sandbox paper also keeps `knight` ($10,000).

API-only enforcement lives on the web challenge order routes (`POST/DELETE/PATCH /challenges/:id/orders…`). The trading API path is unchanged.

`TradingService.touch` (every authenticated key use) notifies the agent store so status becomes `live`.

Account menu **Challenge key** binds the selected evaluation challenge, or the first evaluation challenge if none is selected. It does not hardcode `accounts[0]` when that row is a funded account.

## 6. UI

### 6.1 TopBar

Replace **Called It** with **Competition** (`/competition`) in the app nav and the landing nav. `/calledit` stays registered in `App.tsx`.

### 6.2 `/sandbox`

Default tab: **My agents**. Second tab: **Backtest**.

Backtest landing keeps the centered hero prompt. If the wallet already has chats, the left sidebar lists them with **+ New chat**. Submitting a prompt (or a quick example) switches at once into a two-pane workspace: chats on the left, a scrollable thread on the right with user bubbles and inline backtest results, and a sticky composer for follow-ups such as "add a 2% stop loss". Threads persist on the server when chat is on, and in wallet-keyed local storage otherwise. `pnpm web:stub` runs a local heuristic chat so this workspace works without an OpenRouter key. The form remains available from the landing Chat / Form switch. On a narrow screen the chat list is a drawer.

My agents, matching the approved desktop mockup:

- Header **My agents**, count, **My agents | Backtest** toggle, **+ New agent**.
- Agent rows: knight badge (`/art/knights/{avatar}-active.png` or `pixel-active.png`; dormant art when waiting), name, tier/mode pill, Live / Waiting for agent, equity, PnL, dotted sparkline.
- Right inspector: status, Pixel Knight / Sandbox pill, competition chip, closed PnL, API key create/copy/revoke, MCP / REST copy blocks, docs links, competition enroll.
- Dark dotted card textures, dotted sparkline baselines, display headers.
- Empty and signed-out states stay on this layout.

### 6.3 `/competition`

Overview, Pixel Knight rules (same percentages as Squire: 10% target, 3% daily, 6% static, 3 days, no best-day consistency rule), entry CTAs (buy Pixel Knight, connect an agent on `/sandbox`), live leaderboard table. Empty layout stays sharp with a short empty note. No fake ranked traders.

## 7. `/llms.txt`

Plain text for agents: Garuda markets, Pixel Knight competition rules, REST `/api/v1`, MCP `/api/mcp`, key format `gks_…`, and a short quickstart. Served by the API and as a static web file. Vite proxies `/llms.txt` to the API in dev.

## 8. Tasks

1. Write this PRD.
2. Migration `031_ai_agents.sql` and migrate-test list.
3. Agent + competition stores (memory and Postgres), service, routes, `/llms.txt`.
4. `pixel_knight` on sandbox schemas, paper accounts, and backtests.
5. API-only enforcement on competition-enrolled challenge web orders.
6. TopBar, `/sandbox` My agents + Backtest, `/competition`, Account menu challenge-key binding.
7. Tests: migrations, agent CRUD, API-only enforcement, `/llms.txt`, leaderboard, Pixel Knight paper/backtest tier.
8. `pnpm test`, web `tsc --noEmit`, web production build. Do not deploy.

## 9. Checks

- Existing routes and tests stay green.
- Create a sandbox agent on localhost, copy MCP config, see Waiting for agent.
- Enroll a Pixel Knight agent; a terminal order on that challenge is refused; an API order is accepted.
- `/competition` leaderboard lists the enrolled agent.
- `/llms.txt` returns the guide.
- `/calledit` still loads.
