# PRD: Garuda Social

Version 0.2 · **Approved for Phase 1** (Garuda-only v1) · 2026-12-10 · Owner: Anthony (garuda.markets)

This document is the spec. Phase 1 is approved and built on branch `cursor/garuda-social-v1`; it deploys only when Anthony says. Phases 2–4 are not approved yet. It does not change payout math, Path to Funded numbers, checkout, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, and the rest). Nothing here moves money.

Related PRDs: `farcaster-mini-app.md` (cards, leaderboard, handles), `farcaster-mini-app-trading.md` (trading inside the frame), `account-menu-referrals.md` (account menu, referrals), `verifiable-funded.md` (what "verified" means for Garuda accounts). Concept designs: `/workspace/garuda-prop-social/` (reference mockup: "Social media for prop traders. Share funded trades. Flex payouts. One tap.").

Research date for every external fact: 9–10 Dec 2026. Facts are from each firm's own docs or site unless a source says otherwise. Anything not found is marked **unknown**. Firm claims are vendor claims, not audits.

## 1. Goal

One line: **an aggregate social platform for prop traders, where every card says how it was verified.**

1. Traders post and follow on Garuda. Garuda trades, accounts, payouts and knights are already in our Postgres, so those cards are **verified by Garuda**.
2. A trader can link a wallet and show that they hold or were paid by **other** onchain prop firms (Propr, Iceberg, Hypernova and others), but only to the level the public data supports. The profile says which level, per firm.
3. One tap shares a card to X and Farcaster. Garuda is the home; X and Farcaster are distribution. The `/m` mini app stays the Farcaster entry point.

Why it matters for Garuda: our locked definition is that funded traders' orders execute on a live public onchain venue. Almost every other "onchain" prop firm is simulated and only records accounts or payouts onchain (see section 6). A social layer that labels this honestly makes Garuda's verified execution visible, instead of looking the same as a payout screenshot.

## 2. Decisions already made (not reopened here)

Answered by Anthony on 2026-12-10 (open questions 1, 2, 3, 4, 6):

- **Anyone signed in (Privy) can post.** No Garuda-account or verified-link gate. A poster needs a handle (set when they join Social).
- **"Paid by Propr/<firm>, verified onchain" can ship without telling the firms first** (Phase 2).
- **Ship the Garuda-only v1 (Phase 1) first.** External links come later.
- **Message button is hidden in v1.**
- Firm names are plain text, no logos.
- Copy trade and Stories stay out.

Earlier decisions:


- We build our own platform. We are not a Farcaster client.
- Sign-in is Privy (already used; Privy users carry a Solana wallet, embedded or external, see `packages/api/src/privy.ts`).
- Share to X and Farcaster is one tap.
- Copy trade is out of v1.
- Stories are v2.
- Payout stats and payout cards show only real payouts. Empty state otherwise.
- Garuda trade, account and knight data is in our Postgres, so Garuda cards are "verified".

## 3. Users

| User | Wants | v1 answer |
| --- | --- | --- |
| Garuda trader (challenge or funded) | Flex a funded account, a payout, a good trade. Get followers. | Post with a Garuda-verified card. Profile with real stats. |
| Trader with accounts at other firms | One profile for all their prop results. | Link wallets. Show what can be proven, labelled. |
| Follower / prospect | Find traders worth following. Judge if a claim is real. | Feed, profiles, tier labels on everything. |
| Garuda (Anthony) | Distribution, retention, proof that Garuda execution is real. | Share cards to X and Farcaster. Referral link on shared cards (existing `?ref=`). |
| Other firms (later) | Their traders show up with verified results. | Partner program (phase 4). Not needed for v1. |

## 4. Scope

### 4.1 v1

- Profiles: handle (reuse `trader_handles`), display name, avatar, bio, join date, follower and following counts.
- Posts: text (max 500 characters in v1, open question 7) plus at most one card. Replies, likes, reposts (plain repost, quote later), bookmarks, view counts.
- Follows. Block and mute.
- Feed tabs: **Following**, **For you**, **Funded**, **Challenges**. (Mockup shows For you / Funded / Challenges; Following is added because a social product needs it.)
- Garuda cards (tier 1): trade card, payout card, account milestone card (passed, funded, level up, knight).
- Profile tabs: **Posts**, **Trades**, **Payouts** (Payouts tab hidden until the trader has a real payout).
- Notifications: in-app list (follow, like, reply, repost, mention). Farcaster push for users who added the mini app, through the existing `farcaster_notification_tokens` table.
- Share to X and Farcaster from any card. Card image from the existing PNG pipeline (`/m/og/...`, 1200×800 RGB, no alpha).
- Moderation basics: report, hide, admin takedown, rate limits (section 12).
- **Linked external accounts, read-only and opt-in** (phase 2 in the task list, still part of v1 launch if ready): wallet-signature link, payout-proof badges for the firms marked "yes" or "partial" in section 6.

### 4.2 Later (not v1)

- Stories (v2). Copy trade (not planned; reopens only if Anthony asks). DMs ("Message" button in the mockup is hidden in v1, decided). Quote reposts, lists, communities. Trader-wide search beyond handle. Push email digests.
- Own-wallet venue stats (Hyperliquid, Phoenix, o2) as a Tier 2 "venue-verified" source (phase 3).
- Firm partnerships and read-only firm APIs (phase 4).
- Any paid feature, tipping, or token. None proposed.

### 4.3 Not in scope, ever, for this PRD

Taking a firm login, password, session cookie or a **trading-scope** API key from a user. Posting on the user's behalf to X or Farcaster without a tap. Showing a full wallet address publicly.

## 5. Verification tiers

Every card, stat and badge carries exactly one tier. The tier is stored, never inferred at render time.

| Tier | Name | What it means | Who can produce it | Badge |
| --- | --- | --- | --- | --- |
| **T1** | Garuda native | Data comes from the Garuda ledger (fills, challenges, payouts with signatures, knights). The user cannot edit it. | Garuda traders only. | "Verified by Garuda". Funded badge only here. |
| **T2** | Onchain-verified external | A public chain record, tied to the user by a wallet signature (or a proof-by-transfer), read by Garuda. The badge also names the **evidence kind** (below). | Linked wallets. | "Verified onchain · Paid by `<firm>`" etc. |
| **T3** | Self-reported | The user typed it, uploaded a CSV or screenshot, or pasted a link. | Anyone. | "Unverified" (grey). |

T2 evidence kinds (shown on the badge, because they prove different things):

| Evidence kind | Proves | Does not prove |
| --- | --- | --- |
| `payout` | The linked wallet received USDC from the firm's published payout contract or wallet. | Account size, win rate, anything about trades. |
| `account_record` | The firm's contract holds an account record for the linked wallet (rules, passes, breaches, equity updates). | Trades and positions, which stay offchain at the firm. |
| `venue_fills` | The linked wallet's own fills on a public venue (Hyperliquid, o2, Phoenix). | That the account belonged to a prop firm. It is the trader's own venue history. |
| `firm_attested` (phase 4, partner only) | A firm's own API vouches for the data, via a read-only grant or a partner endpoint. | Anything beyond what the firm says. Not onchain. |

Rules:

1. **T1 and T2 are never mixed in one number.** Headline stats on a profile (win rate, average R, challenges passed, payouts) are T1 only. External results sit in a separate "External accounts" block, one row per firm, each with its tier and evidence kind.
2. **T3 never feeds** a leaderboard, the Funded tab, a headline stat, or a badge.
3. **No "Funded" badge from T2 or T3.** The orange "Funded $100K" badge in the mockup means a Garuda funded account (T1). An external result reads "Paid by Propr · verified onchain", not "Funded $X". Reason: most external accounts are simulated (section 6), and our definition of funded is live onchain execution.
4. The firm name appears as plain text. No firm logos in v1 (open question 4).

## 6. External firm verification feasibility

### 6.1 Summary

Headline finding: **for most firms, a trader's trades are not onchain, so we can verify that someone was paid and sometimes that an account exists, not what they traded.** Only o2 (Turbo) and Garuda itself execute trader orders on a public venue. For Hyperliquid-based firms (Propr, Iceberg, Hypernova, OWNIT, CarrotFunding), the docs say trader accounts are simulated and any hedge or copy is done by the firm in its own wallets, so per-trader trades are not readable from Hyperliquid's public API.

How to read the table: **Yes** = can be verified onchain for that data type with a wallet signature, from public data. **Partial** = only some data types, or only with an open dependency. **No** = nothing attributable to a trader from public data found.

| Firm | Venue, chain, execution | Trader account is | Public read of the trader's data | Ownership proof | API / partner | Verifiable |
| --- | --- | --- | --- | --- | --- | --- |
| **Propr** | Hyperliquid prices. Every trade runs on a **simulated account** and is a signal; Propr decides whether to copy it live (A-book, settles on Hyperliquid in the firm's wallets) or keep it internal (B-book). [FAQ](https://www.propr.xyz/) | Offchain account id (`accountId`), tied to an app.propr.xyz login (Google). Not an onchain address. | **Payouts:** onchain USDC, every payout listed with a tx hash on [/transparency](https://www.propr.xyz/transparency); Payout Junction reads them from a payout contract ("USDC on Ethereum"). **Trades and balances:** not public ("Trader accounts: Not public", [Payout Junction](https://payoutjunction.com/on-chain-prop-firms)). | Payout wallet signature (match payouts from Propr's published payout contract/wallet to the signed wallet). Payout wallet address list: **unknown** (must be pulled from `/transparency` or the contract). | REST API + Python/JS SDKs ([docs](https://github.com/XBorgLabs/propr-docs), [OpenAPI](https://propr.xyz/openapi.json)), auth by `X-API-Key`. The key has **full account access (orders, positions, trades)**, no read-only scope, no OAuth documented. Partner program: **unknown**. | **Partial** (`payout`). Trades: no. |
| **Iceberg** | Hyperliquid prices and depth. "Simulated orders do not place trades on Hyperliquid." Funded accounts are simulated; real USDC paid from a public payout pool on Arbitrum. [Docs](https://docs.iceberg.cash/) | Offchain account in app.iceberg.cash. Sign-in by email, Google or external wallet **through Privy**. Payouts go to an **in-app account wallet** (native USDC on Arbitrum One). [Docs](https://docs.iceberg.cash/usdc-checkout) | **Payouts:** onchain from a published payout pool address, with a payout "certificate" and tx hash per payout ([docs](https://docs.iceberg.cash/transparency)). **Trades and balances:** offchain. CSV export exists for the user ([docs](https://docs.iceberg.cash/analytics)). | Sign with the in-app wallet: **unknown** if the user can sign or export its key. Fallback: **proof by transfer** (section 7.3), if the in-app wallet can withdraw an exact small amount to a Garuda address. Not confirmed. | No public API found in the docs (**unknown**). Partner program: **unknown**. Not on Payout Junction's on-chain list as of 9 Dec 2026. | **Partial** (`payout`, if the wallet-control problem is solved). Trades: no (CSV = T3). |
| **Hypernova** | Hyperliquid market data; "orders are filled internally, **not routed to Hyperliquid**" ([rulebook](https://hypernova.xyz/rulebook), as captured in our Competitors DB). Accounts, rules, equity updates, passes, breaches, payouts recorded on **Arbitrum**. [Docs](https://hypernova.xyz/docs/smart-contract) | **Onchain record** in the `TradingAccounts` contract, tied to the user's embedded Arbitrum wallet ("fully owned by you", key exportable). | **Account records and payouts: yes** (contract). Positions and live balances: offchain. Payout Junction reads evaluations and payouts per account from the contracts. | Wallet signature from the Hypernova wallet (key export documented) or any wallet that is the account owner. Full contract addresses are truncated in the docs page (`0x429d…4fcb`); **full addresses and whether the ABI/source is verified: unknown, check Arbiscan**. | **Public API with read-scoped keys**, in pilot ([docs](https://hypernova.xyz/docs/api/overview.md)): `ListAccounts`, `ListTrades`, `GetAccountSnapshot`. Keys are per user, "read" scope exists. Hypernova itself lets users prove a Hyperliquid wallet by message signature for its Nova Score ([docs](https://hypernova.xyz/docs/nova-score.md)). Partner program: **unknown**. | **Yes** (`account_record`, `payout`). Trades: only via a read key (`firm_attested`, pilot). |
| **FundedHive** (candidate, **not in our Notion DBs**; found via Payout Junction) | Offchain simulated environment; terms say funded stage may be A-book at an affiliated entity (sources conflict, see [PropCritic](https://propcritic.com/firms/fundedhive/payout-rules)). Purchases, passes, funded accounts and payouts on **Arbitrum** (purchases also Ethereum). | Wallet-based "Web3 anonym account"; funded account is an onchain record. | Payouts, passes, funded accounts: yes. **Balances and positions: not public** ([Payout Junction](https://payoutjunction.com/firms/fundedhive)). | Wallet signature (the payout wallet is the user's own wallet, per the firm's [statement](https://x.com/FundedHive/status/1996752980108808635)). | API / partner: **unknown**. | **Yes** for `payout` and `account_record` (funded status). Trades: no. |
| **OWNIT** | Hyperliquid prices, **simulated**; "does not mean trades are executed on a blockchain" ([docs](https://docs.ownit.xyz/trading/what-on-chain-means)). A **Solana program** records account creation, rules, every trade and fill, evaluation events, payouts ([docs](https://docs.ownit.xyz/appendix/smart-contract)). Phoenix and Lighter listed as "coming soon". | Onchain record on Solana. **Private beta, invitation code only.** | Per the docs, all of it is readable on Solana. Account layout and whether records are keyed by user wallet: **unknown**. | Solana wallet signature (we already do SIWS). | **Unknown.** | **Partial / unknown** (potentially the best Solana source once public). |
| **CarrotFunding** | Simulated accounts; "Carrot may mirror all, some or none of a trade" ([Notion note](https://app.notion.com/p/41573540fdb981909136c2d090e5141a), rulebook). Vault on HyperEVM, discretionary hedges on HyperCore. Payouts through a pre-authorized payout EOA, approvals by a 2-of-4 multisig. [Proofs page](https://carrotfunding.io/docs/introduction/transparency-and-on-chain-proofs/) | Offchain account. Rulebook mentions NFT performance metadata and Oasis ROFL checks; **not audited, not confirmed by us**. | Payouts from the published payout EOA: yes in principle. Trades: no. | Payout wallet signature. | **Unknown.** | **Partial** (`payout`). |
| **HyperPNL** | Offchain execution; outcomes recorded onchain by a "Data Recorder" contract with user signatures; Payment Router and Payout Treasury contracts ([docs](https://hyperpnl.gitbook.io/docs/architecture/smart-contracts.md)). | Offchain account plus onchain outcome record. | Settlement network and deployed addresses **not established** (our DB note). | **Unknown.** | **Unknown.** | **Unknown** until addresses are published. |
| **Vanta Trading** | Simulated, Hyperliquid/Databento prices. Scoring on **Vanta Network (Bittensor)**; USDC rewards on **Base** paid by direct transfer from a firm wallet; some rewards in Bittensor. [Verify page](https://www.vantatrading.io/verify) | A Vanta Network participant (Bittensor), plus an account on the Vanta platform. | Payout Junction says balances, performance and open positions are public on the network ([source](https://payoutjunction.com/on-chain-prop-firms)). How a person maps to a network id: **unknown**. Bank payouts (42% of ledger rows on 6 Oct 2026) are not chain-verifiable. | Base payout wallet signature for `payout`. Bittensor key proof: **unknown**. | `Partnerships` contact is listed on the verify page. Public API: **unknown**. | **Partial** (`payout` for crypto rewards; network data **unknown** mapping). |
| **Calibur** | Simulated evaluations; rewards paid onchain through a smart contract ([docs](https://docs.caliburprop.com/rewards/)). Sign-in by wallet or email. | Offchain account, wallet login. | Payouts: tx hash per reward. Nothing else found. | Payout wallet signature. Calibur itself whitelisted free evals by payout wallet from Propr, Hypernova, Vanta and Vest ([Calibur claim](https://x.com/Calibur_prop)): the same pattern we propose. | **Unknown.** | **Partial** (`payout`). |
| **o2 (Turbo)** | **Real onchain execution**: Turbo accounts trade o2's capital on dedicated Turbo order books on its onchain CLOB on Fuel. Spot only, 1x. Turbo books match only o2's house market maker and whitelisted market makers ([our DB note](https://app.notion.com/p/42573540fdb981e980b2c18734d25980)). | An onchain trading account owned by a wallet. Up to 5 Turbo accounts per wallet. | **Public REST**: `GET /v1/accounts?owner=`, `GET /v1/trades_by_account` (with `turbo=true`), markets ([docs](https://docs.o2.app/api-endpoints/trading-data.html)). | Wallet signature (Fuel-native or EVM wallet; verification library for Fuel signatures: **unknown**). | Official SDKs ([GitHub](https://github.com/o2-exchange/sdks)). Partner program: **unknown**. | **Yes** (`venue_fills`, plus `account_record`). The only external firm with per-trader public trades. |
| **HyroTrader** | Simulated demo accounts on Bybit or BloFin market data; payouts USDT (Tron, Solana) or USDC (Solana, Arbitrum) ([DB note](https://app.notion.com/p/41973540fdb981dda09ed5fd2372dbe8)). | Offchain. | No published payout address list found in what we reviewed (**unknown**). | Payout wallet, if an address list exists. | **Unknown.** | **No** (not attributable to the firm from public data found). |
| **Breakout (Kraken)** | Simulated capital; Breakout Terminal on Kraken infrastructure; USDC on Ethereum via Payward Oceanic ([DB note](https://app.notion.com/p/41973540fdb981ff8031ed7ceb310aac)). | Offchain. | No published payout address list found (**unknown**). | n/a | **Unknown.** | **No**. |
| **Prediction-market prop firms** (Funding Predicts, PropMarket, Refract Funding, PolyFunded, PolyFundr, Goat Funded Predictions, Maven, PredIQ, PropTide, and others in the [DB](https://app.notion.com/p/42a73540fdb981dcbf29eeb931f64b4f)) | Almost all **Simulated** per our DB. Payout rails vary: USDC to a trader wallet (Refract: Ethereum or Solana), USDC on Polygon (PolyFundr), bank or crypto (others). Prop Hub: challenge simulated, funded may be live (**unclear**). | Offchain. | Payout addresses: **unknown for all**. | n/a | **Unknown.** | **No** for v1; revisit per firm if one publishes payout addresses. |
| *Not prop firms, venues:* Polyield, Gondor, PerpsX, Proto, Perp.com (marked "Live on venue" in our DB) | Real onchain venues on Polymarket or Solana. | The user's own venue wallet. | Public by wallet (Polymarket, Solana). | Wallet signature. | n/a | Treat as **own-wallet sources** (`venue_fills`) in a later phase, not as prop firms. |

Also checked for context: Payout Junction ([payoutjunction.com](https://payoutjunction.com/)) lists four on-chain prop firms (Propr, Hypernova, FundedHive, Vanta Trading) and publishes aggregate-only pages, no per-trader data. It can help us find a firm's payout addresses and sanity-check our own reads. It is a third party; we do not depend on it for any badge.

### 6.2 Own-wallet sources (not firm accounts)

| Source | What is public | Ownership proof | Verifiable |
| --- | --- | --- | --- |
| **Hyperliquid** (any trader's own wallet) | Public info API by address: `clearinghouseState`, `userFills`, `portfolio`, `subAccounts`, `userRole`. HIP-3 fills carry a dex prefix (e.g. `xyz:XYZ100`). [Docs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) Query by the real master or sub-account address, not an agent wallet. | EVM message signature (EIP-191). Safe/contract wallets need ERC-1271. Hypernova already uses this pattern for Hyperliquid wallets. | **Yes** (`venue_fills`). Gives a trader's own track record, not a prop account. |
| **Phoenix / Solana** | Garuda funded subaccounts are Phoenix children of one trader authority (`verifiable-funded.md`). Reads for other Phoenix traders: **unknown**; check the existing `packages/chain` reader. | SIWS (already built). | **Yes** for Garuda accounts (T1). Others: unknown. |
| **o2 / Fuel** | See table above. | Wallet signature. | **Yes**. |

### 6.3 What the research means for the product

1. **"Is this person funded at Propr?" cannot be answered from the chain.** Propr, Iceberg, OWNIT, Carrot, Hypernova and the rest keep trades and live balances offchain. What we can show is "received N payouts totalling $X from Propr (verified onchain)". That is useful social proof, but it is not "funded", and not a trade.
2. **Hypernova and FundedHive are the best external sources** for "has an account / passed / is funded", because their account records are onchain by wallet.
3. **o2 is the one external source that can fill the Trades tab with verified trades.**
4. **Any external firm showing per-trader trades will be T3 or `firm_attested`** until the firm offers a read-only grant. Propr's current API key is trading-scope, so we must not accept it. We would ask Propr for a read-only scope or a signed export. Hypernova's read-only key scope already exists; a partnership would turn the pilot into something we can use.
5. **Payout wallets can be sold, lent or be exchange deposit addresses.** A wallet signature proves control now, not identity over time. See anti-fake (section 12).

## 7. How linking works

### 7.1 Link a wallet (all T2 kinds)

1. Signed in user opens Profile → External accounts → Link.
2. They pick the chain family (Solana, EVM, Fuel later) and firm (or "Hyperliquid wallet").
3. API issues a single-use challenge: domain `garuda.markets`, handle, firm slug, chain, nonce, issued-at, expiry (10 minutes). Same nonce table pattern as `auth_nonces`.
4. The user signs the challenge in the wallet. The message contains no transaction.
5. API verifies: Solana ed25519 (existing), EVM EIP-191 (new; ERC-1271 for contract wallets as a follow-up), Fuel (library TBD).
6. API stores the link `pending`, then runs the firm's reader (section 7.4). On success, `verified`. On nothing found, `no_evidence`; the user can keep it private or remove it.
7. A wallet can be linked to one Garuda profile at a time. A second claim goes to a dispute queue (section 12).

### 7.2 Visibility (privacy)

Each link has its own switches, all default **off**:

- `show_firm`: show "Paid by Propr" on the public profile.
- `show_amounts`: show totals.
- `show_proof_links`: show explorer links. **Warning shown to the user:** a tx hash link reveals the wallet on the explorer.

With proof links off, the public sees a **Garuda attestation** ("Garuda checked 14 payouts from Propr to a wallet this trader controls, total $X, as of date") and no hash. The full wallet is never returned by any public endpoint. Admin responses return it only to the admin token and never log it.

### 7.3 Proof by transfer (fallback for in-app wallets)

For firms whose payout wallet is an in-app wallet that cannot sign for outside apps (Iceberg is the case to test):

1. Garuda shows a unique tiny USDC amount and a receive-only Garuda verification address.
2. The user withdraws exactly that amount from the in-app wallet using the firm's own withdraw screen.
3. Garuda sees the transfer, so the sender is a wallet that can move funds, which proves control.

Open: whether Iceberg's withdraw allows amounts this small, and the network fees. Not tested. Garuda never sends funds in this flow.

### 7.4 Readers (server side, read-only)

| Reader | Input | Output |
| --- | --- | --- |
| `payout` (EVM or Solana) | Linked wallet, firm payout contract/wallet list | Transfers: tx hash, time, amount, token, chain. Stored in `external_evidence`. |
| `account_record` (Hypernova, FundedHive, OWNIT) | Linked wallet, contract address and ABI/IDL | Account list with rules, status (assessment, funded, breached), pass time. |
| `venue_fills` (Hyperliquid, o2) | Linked wallet | Closed trades as normalized rows (symbol, side, size, entry, exit, pnl, time). |

Firm payout address lists are configuration, reviewed by a human, with the source link stored. A firm with no published list is not supported. We never guess an address.

### 7.5 Not supported, on purpose

- Pasting a firm API key with trading rights (Propr today). Reason: one leak moves a user's account. Hypernova's docs also say giving a key to another person so they can trade the account is credential sharing; they do not address read-only keys in what we read, so any read-key use needs the firm's OK.
- Email or screenshot as a proof of an account. These can be posted, as T3, with an "Unverified" label.

## 8. Data model

Postgres, next migration number `023`. Money in decimal text or `double precision` to match the ledger. Times `bigint` ms like existing tables. Wallets are stored as today (server side), never returned by public endpoints.

```
-- identity: reuse trader_handles (handle, wallet, fid). Add a profile table keyed by handle.
social_profiles (
  handle text PRIMARY KEY REFERENCES trader_handles(handle),
  display_name text, bio text, avatar_url text,
  created_at bigint, updated_at bigint,
  disabled_at bigint            -- admin
)

social_posts (
  id text PRIMARY KEY, author_handle text, kind text,        -- 'post' | 'reply' | 'repost'
  parent_id text, root_id text,                              -- replies and reposts point at another post
  body text, card_id text, created_at bigint, deleted_at bigint,
  hidden_reason text, view_count bigint DEFAULT 0
)
social_cards (                                               -- immutable snapshot taken at post time
  id text PRIMARY KEY, kind text,                            -- 'garuda_trade' | 'garuda_payout' | 'garuda_milestone'
                                                             -- | 'external_payout' | 'external_account' | 'self_reported_trade'
  tier text,                                                 -- 'T1' | 'T2' | 'T3'
  evidence_kind text,                                        -- null for T1; 'payout' | 'account_record' | 'venue_fills' | 'firm_attested'
  source_ref text,                                           -- internal id (fill id, payout id, evidence id)
  payload jsonb,                                             -- public fields only, no wallet
  payload_hash text, created_at bigint
)
social_follows      (follower text, followee text, created_at bigint, PRIMARY KEY (follower, followee))
social_likes        (handle text, post_id text, created_at bigint, PRIMARY KEY (handle, post_id))
social_bookmarks    (handle text, post_id text, created_at bigint, PRIMARY KEY (handle, post_id))
social_blocks       (handle text, blocked text, kind text, created_at bigint)   -- 'block' | 'mute'
social_notifications (
  id text PRIMARY KEY, handle text, kind text,               -- follow | like | reply | repost | mention | payout_verified | link_verified
  actor_handle text, post_id text, created_at bigint, read_at bigint
)
social_reports (id text PRIMARY KEY, reporter text, post_id text, handle text, reason text, status text, created_at bigint)
social_counters (post_id text PRIMARY KEY, likes int, replies int, reposts int)  -- or computed; decide at build

linked_external_accounts (
  id text PRIMARY KEY, handle text,
  firm_slug text,                                            -- 'propr' | 'hypernova' | 'hyperliquid' | ...
  chain text, address_hash text,                             -- sha256 of the address, for uniqueness checks
  address text,                                              -- server side only
  proof_kind text,                                           -- 'signature' | 'transfer'
  status text,                                               -- 'pending' | 'verified' | 'no_evidence' | 'removed' | 'disputed'
  show_firm boolean DEFAULT false, show_amounts boolean DEFAULT false, show_proof_links boolean DEFAULT false,
  created_at bigint, verified_at bigint, last_synced_at bigint,
  UNIQUE (chain, address_hash)
)
external_evidence (
  id text PRIMARY KEY, link_id text, kind text,              -- 'payout' | 'account_record' | 'fill'
  tx_ref text,                                               -- tx hash or signature, server side
  amount text, token text, occurred_at bigint, data jsonb,
  UNIQUE (link_id, tx_ref, kind)
)
firm_sources (                                               -- reviewed configuration, per firm
  firm_slug text PRIMARY KEY, display_name text, chain text,
  payout_addresses jsonb, contract_refs jsonb, source_links jsonb,
  reviewed_by text, reviewed_at bigint, enabled boolean
)
```

Notes:

- `trader_handles` keeps being the public identity. A Privy email user without a handle cannot post until they pick one.
- Post counts are denormalized in `social_counters`; views are batched.
- Stats are never stored as truth. They are computed from ledger and evidence rows on read or by a nightly job, and each stat row records its tier.

## 9. Feed ranking (basics)

No ML in v1.

- **Following:** reverse chronological, posts and reposts from people the user follows.
- **For you:** one score per post, cheap to compute at read time:

  `score = trust × (1 + likes + 2×replies + 3×reposts) / (age_hours + 2)^1.5`

  - `trust`: T1 card = 1.5, T2 = 1.2, no card = 1.0, T3 card = 0.6.
  - Author diversity: at most 2 posts per author in a page of 20.
  - Muted, blocked, hidden and reported-over-threshold posts are removed first.
  - A small boost for authors the user follows' follows. Skipped if the graph is too small.
- **Funded:** posts whose card is a Garuda funded-account card or payout card (T1 only).
- **Challenges:** posts whose card is challenge progress or a pass (T1 only).
- Cold start: new users see top T1 posts from the last 7 days, then Following fills in.
- Numbers (weights, decay) are tunable constants in `@garuda/rules`-style module, not hand-typed in the UI.

## 10. Trade card generation

- Card is created **server side from a source id**, never from client-sent numbers. The client sends `{kind, source_id}` and the API builds the payload.
- Garuda trade card fields: pair, side, size, entry, exit, net P&L, R (null when no stored stop, same function as the Farcaster PRD `rMultiple`; a missing stop is never scored as zero), account size, Challenge or Funded, time, and either a venue link (live fills) or an explicit "simulated" proof. This is the same data as the existing `/m/trade/:id`.
- Payout card: amount, account size, status, time, and the payout signature link only if the trader opted in (`showWallet`-style switch already exists for listings). Empty state when there are no payouts.
- External payout card (T2): firm name, count, total, "as of" date, evidence kind. Proof links only if `show_proof_links`.
- Self-reported trade card (T3): user-typed fields, grey, "Unverified". No chart image of unknown origin is accepted in v1.
- Snapshot: `payload` plus `payload_hash` saved at post time. If the source later changes (an admin correction), the post shows "updated" and the card is re-rendered from the source. Posts cannot silently show stale numbers.
- Image: 1200×800 RGB PNG, no alpha, from the existing renderer. Tier and evidence kind are printed on the image, so a screenshot still carries the label.
- Share sheet: copy link, share to X (intent URL), share to Farcaster (`castShareUrl` `/m/share`, composer). We do not post for the user.
- Fields that are never on a card: full wallet, email, IP, subaccount index, challenge secret ids.

## 11. Privacy

- Public endpoints never return a full wallet. Not on profiles, cards, evidence, or errors. A shortened form (first 4, last 4) is also not shown in v1, because it still leaks across linked pages.
- Linking is opt-in per account, and visibility is opt-in per link (section 7.2). Linking does not publish anything by itself.
- Removing a link hides it right away and deletes its `external_evidence` rows (after 7 days, to allow a dispute). Posts that quoted the evidence keep the T2 card snapshot unless the user also deletes the post, because a card is a signed statement at that time. Open question 8.
- Wallet-to-handle linking is a privacy risk on its own: a public Garuda profile plus a public payout tx hash links a person to a wallet. Hence proof links default off.
- Logs: handle, firm slug, status, error. No wallet, no email, no API key.
- Waitlist emails and wallets stay out of social data. This PRD adds no new use of them.
- Data deletion: delete account removes profile, posts, follows, likes, links, evidence. Ledger rows (T1) stay, since they are the firm's record.

## 12. Anti-fake and spam

| Risk | Measure |
| --- | --- |
| Fake PnL screenshot | No uploaded trade images in v1. Cards are only built from ledger or chain reads. Self-reported text is T3 and cannot feed stats or boards. |
| Borrowed or sold payout wallet | Signature proves control now only. Evidence is re-checked on a schedule; the badge shows "as of date". A link can be disputed. Link requires a **fresh signature** every 90 days to stay verified. |
| Same wallet claimed by two profiles | Unique `(chain, address_hash)`. A second claim opens a dispute; both are `disputed` and hidden until an admin resolves. |
| Wallet is an exchange deposit address | Cannot sign; link fails; no proof. Not a bypass. |
| Wrong firm attribution (a transfer that only looks like a payout) | Only transfers from the reviewed `firm_sources` payout addresses count. Amount and time stored. Unknown firms are not supported. |
| Impersonation of a known trader or a firm | Reserved handles (firm names, `garuda`, `admin`). Verified-link badge shows the firm only when evidence exists. Report flow. |
| Spam and link farms | Rate limits per handle and IP hash: posts, replies, follows, likes, link attempts. New accounts (first 24 hours): no links in posts, lower caps. Duplicate-text detection. Report threshold hides a post for review. |
| Sybil follower farming | Counts shown are real counts, but ranking ignores accounts with no T1 or T2 evidence and under 24 hours old. |
| Abusive content | Report, hide, block, mute. Admin takedown with reason. Upload scanning if avatars are uploaded (reuse `uploads.ts` limits). |
| Wash trade cards | Garuda trade cards need a closed fill with minimum notional and hold time (values in rules module). Below it, the card says "small trade" or is not offered. |
| Misleading marketing of other firms | Affiliate or referral links to other firms are not allowed in v1. Garuda's own `?ref=` is the only referral shown. |
| Posting investment advice | Footer and share text carry "Not financial advice. Past results do not predict future results." Legal review is open question 9. |

Posting gate (decided 2026-12-10): **anyone signed in can post** once they have a handle. Spam is held back by the guards above (rate limits, duplicate check, link and mention caps) and admin hide, not by an account gate.

## 13. API

All JSON, session auth as today (`Authorization` session token). Public reads need no auth. Paths are under the API root (nginx strips `/api`).

**Profiles**

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/social/profiles/:handle` | Public profile, T1 headline stats, external blocks the user made visible, follower counts. No wallet. |
| PATCH | `/social/me` | Display name, bio, avatar. |
| GET | `/social/profiles/:handle/posts` `…/trades` `…/payouts` | Profile tabs. `payouts` empty until a real payout exists. |
| POST | `/social/follows` / DELETE `/social/follows/:handle` | Follow, unfollow. |
| GET | `/social/profiles/:handle/followers` `…/following` | Paged. |
| POST / DELETE | `/social/blocks` | Block, mute. |

**Posts and feed**

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/social/posts` | `{body, card?: {kind, source_id}, parent_id?}`. The server builds the card. |
| GET | `/social/posts/:id` | Post, card, counters, replies page. |
| DELETE | `/social/posts/:id` | Author or admin. |
| POST / DELETE | `/social/posts/:id/like` `…/repost` `…/bookmark` | Idempotent. |
| GET | `/social/feed?tab=following\|for-you\|funded\|challenges&cursor=` | Cursor paging. |
| GET | `/social/bookmarks` | Own bookmarks. |
| POST | `/social/posts/:id/view` | Batched view counter. |
| GET | `/social/search?q=` | Handle search in v1. |

**Cards and sharing**

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/social/cards/:id` | Card JSON. |
| GET | `/social/og/card/:id.png` | 1200×800 PNG, RGB, no alpha. |
| GET | `/social/share/:post_id` | HTML page with `fc:miniapp` meta and Open Graph tags, link target for X and Farcaster. |
| GET | `/social/me/cards/available` | The user's own T1 sources they can post (recent closed fills, payouts, milestones). |

**Notifications**

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/social/notifications?cursor=` | |
| POST | `/social/notifications/read` | |

**External accounts**

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/social/firms` | Supported firms with the evidence kinds we can read and the source links. |
| POST | `/social/links/challenge` | `{firm_slug, chain}` → nonce and message. |
| POST | `/social/links` | `{challenge_id, signature}` → creates a pending link and starts the read. |
| GET | `/social/me/links` | Own links, status, visibility switches. The only place the owner sees a shortened address. |
| PATCH | `/social/me/links/:id` | `show_firm`, `show_amounts`, `show_proof_links`. |
| DELETE | `/social/me/links/:id` | Remove. |
| POST | `/social/me/links/:id/refresh` | Re-read evidence, rate limited. |

**Reports and admin** (admin token, same style as `/admin`)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/social/reports` | |
| GET | `/admin/social/reports` · POST `/admin/social/posts/:id/hide` · POST `/admin/social/links/:id/resolve` | Queue, takedown, dispute resolution. |
| GET / PUT | `/admin/social/firms` | Review and enable `firm_sources`. |

## 14. Why not a Farcaster client (record)

Already decided; reasons kept here for the PRD record. Garuda verified cards, funded badges and payout cards are our data and do not exist as Farcaster primitives. A Farcaster-only feed would also need us to filter non-trader noise and own spam without owning the moderation. Most prop traders are on X. We still ship to Farcaster through `/m` and share casts.

## 15. Phased task breakdown

Each phase ends in something he can open. Nothing deploys without his say. Order matters: T1 first, because it is the moat and needs no research dependency.

**Phase 0: spec and design**
- 0.1 Anthony answers section 16 questions.
- 0.2 Design pass from `/workspace/garuda-prop-social/` concept: feed, profile, composer, link flow, tier badges (including empty states).
- 0.3 Legal read of the disclaimer and the "no firm logos" call (open questions 4 and 9).

**Phase 1: Garuda Social core (T1 only)**
- 1.1 Migration `023` for profiles, posts, cards, follows, likes, bookmarks, blocks, notifications, reports, counters.
- 1.2 Profile API and page (T1 stats: win rate with a minimum trade count, average R from trades with a stop, challenges passed, funded accounts, payouts from real payouts only).
- 1.3 Post, reply, like, repost, bookmark API and UI.
- 1.4 Follow graph, Following feed, cursor paging.
- 1.5 Card builder from ledger (trade, payout, milestone), PNG renderer reuse, share to X and Farcaster.
- 1.6 For you, Funded, Challenges ranking.
- 1.7 Notifications (in-app, Farcaster push through existing tokens).
- 1.8 Moderation: rate limits, report, hide, admin queue, reserved handles.
- 1.9 Tests: card builder (no client numbers), privacy (no wallet in any public response), ranking, empty states.

**Phase 1 build plan (approved 2026-12-10, branch `cursor/garuda-social-v1`)**

| # | Task | Where | Status |
|---|---|---|---|
| P1.1 | Migration `023_social.sql`: profiles, posts (replies via `parent_id`, card snapshot, soft delete, admin hide), likes, reposts, bookmarks, follows, notifications | `packages/db/migrations` | done |
| P1.2 | `SocialStore`: memory and Postgres, counters kept in the same transaction | `packages/api/src/social/store.ts` | done |
| P1.3 | Cards from our own records only: trade (closed fill, R null without a stop) and paid payout. Client sends ids, never numbers. Demo never counts | `social/cards.ts` | done |
| P1.4 | Profile stats: avg R, win rate, challenges passed, funded accounts, Funded badge, payouts only when paid (empty state otherwise). Scope: all paid accounts once the trader joins Social, listed accounts only before | `social/cards.ts`, `service.ts` | done |
| P1.5 | Service: posts, replies, like, repost, bookmark, views, follow, notifications, search; feeds For you (section 9), Following, Funded, Challenges | `social/service.ts` | done |
| P1.6 | API under `/social/*`, optional Privy session for reads, required for writes; per-wallet rate limits; spam guards; admin hide | `social/routes.ts`, `app.ts` | done |
| P1.7 | Share: `/social/share/:id` (OG + `fc:miniapp`), `/social/og/post/:id.png`; X and Farcaster intent links in the UI. Garuda never posts | `social/page.ts`, web | done |
| P1.8 | Wiring: Pg store in the worker, shared handle store with `/m` | `worker/src/server.ts` | done |
| P1.9 | Web: `/social` (light feed, composer, trade attach, tabs), `/social/u/:handle` (dark profile, Follow, Posts/Trades/Payouts), `/social/p/:id`, `/social/notifications`. No Message, no Copy trade | `packages/web` | done |
| P1.10 | Tests: no wallet in public responses, card from source, null R, payout empty state, feeds, guards; memory + pg-mem + real Postgres | `packages/api/test/social.test.ts` | done |

**Terminal share (approved by Anthony 2026-12-10, branch `cursor/garuda-social-terminal-share`)**
- On /terminal, the History tab shows a small share icon (tooltip "Share to Social") inside the Realised cell of each closed trade. Inline, so the row layout does not change. Opens `/social?attach=trade:<accountId>:<fillId>`.
- Shown only when the trade can make a card: a closing fill (closedSize > 0 with a closed direction) on a paid, non-demo account, the same rule as the attachable-trades endpoint. Hidden otherwise, and hidden on the /m desk.
- /social reads `attach`, and the composer takes the card from the viewer's own `GET /social/me/attachable` list, so the numbers come from the server. Posting validates the card again on the server as before. A trade not in that list shows a short note instead of a card.
- Signed out or no handle: the URL keeps `attach`, a hint says the trade will be attached, and after sign-in and the existing join card the composer opens with the card attached.

**Desktop layout (Anthony, 2026-12-10: "/social ... should actually ... adapt to the full desktop view")**
- One shell (`SocialShell`) wraps every /social page: feed, profile, post, notifications, search, composer.
- Phone (<768px): unchanged. One centre column and the floating bottom bar.
- Tablet (768-1023px): two columns. A narrow icon-only left nav (Home, Search, Notifications, Profile, Post) plus the centre column (up to 600px).
- Desktop (>=1024px): three columns, X-style. Left nav with labels (240px), centre column (600px), right rail (320px). The layout is centred, up to 1280px wide.
- Right rail content comes from the API only: a search box (goes to /social/search?q=), "Traders in the feed" (distinct authors in the For you feed, up to 5, not ranked) and "Payouts shared" (payout cards in the feed, shown only when there are some). No invented stats or placeholder numbers.
- The left-nav Post button opens /social?compose=1 and focuses the composer. The site top bar stays. Profile keeps its dark style and the side columns follow it.

Left out of Phase 1 on purpose: milestone cards, blocks, mutes, reports queue, reserved handles, Farcaster push for social notifications, DMs.

**Phase 2: External accounts, payout and account-record proof**
- 2.1 Wallet link flow: challenge, signature, EVM verifier (EIP-191), link table, visibility switches, dispute path.
- 2.2 `firm_sources` config and admin screen. Human review of each firm's payout addresses, with source links.
- 2.3 `payout` reader for **Hypernova** and **FundedHive** first (account records and payouts are onchain by wallet).
- 2.4 `payout` reader for **Propr** (from its published payout contract and `/transparency` list).
- 2.5 Spike: **Iceberg** wallet control (can the in-app wallet sign, or does proof by transfer work?). Decision gate before building 7.3.
- 2.6 Spike: **OWNIT** Solana program layout (is it readable by wallet), **HyperPNL** and **CarrotFunding** addresses, **Vanta** network id mapping. Each ends in "supported" or "not supported yet".
- 2.7 External accounts block on profile, T2 badges, external payout cards.
- 2.8 Fresh-signature refresh every 90 days, scheduled re-checks.

**Phase 3: Own-wallet venue stats**
- 3.1 Hyperliquid reader (`userFills`, `clearinghouseState`, `portfolio`, `subAccounts`, HIP-3 prefix handling). Normalized closed trades.
- 3.2 o2 reader (accounts by owner, trades by account, Turbo books). Fuel signature library spike.
- 3.3 Trades tab shows T2 `venue_fills` trades with their own label, separate from T1.

**Phase 4: Partners and v2**
- 4.1 Ask Propr for a read-only grant or signed export, and Hypernova for a partner arrangement on the read API (pilot). Approach is Anthony's call and a human sends it.
- 4.2 `firm_attested` evidence kind if any firm agrees.
- 4.3 Stories (v2), quote reposts, DMs decision, search upgrade.

## 16. Open questions for Anthony

Answered 2026-12-10: 1 (anyone signed in), 2 (Phase 1 first), 3 (ship without asking), 4 (text only), 6 (hidden in v1). Still open: 5, 7, 8, 9, 10.

1. **Posting gate.** *(answered)* Should posting require at least one Garuda account or one verified link (proposed), or any signed-in user?
2. **How hard to push external firms in v1?** Proposed: ship Phase 1 first, then Phase 2 for Hypernova, FundedHive and Propr payout proof. Or hold the launch until external links are ready?
3. **Can a Propr or Iceberg user be shown "Paid by Propr" without asking those firms?** The proof is public chain data plus the user's own signature. Do you want to get a heads-up or a partnership first, or just ship it?
4. **Firm names and logos.** Proposed: text only, no logos. OK?
5. **Wallet-link storage.** We keep each linked wallet server side so we can re-check it. A user who removes a link loses it after 7 days. Fine, or should we avoid keeping it at all (one-time check only, no re-checks)?
6. **"Message" button.** The mockup has one. Proposed: not in v1 (moderation load). Alternative: link out to the user's X or Farcaster. Which?
7. **Post length and media.** Proposed: 500 characters, one card, no image uploads. OK?
8. **If a user unlinks a firm, do old posts with that firm's card stay?** Proposed: yes, as a dated snapshot, unless they delete the post.
9. **Legal and disclaimer review.** Social posts that show returns, with "Not financial advice" copy. Who reviews, and before launch or after?
10. **Referral link on shared cards.** Attach the poster's own `?ref=` to shared card URLs by default (proposed, uses the existing affiliate system), or leave it off?

Data to confirm before Phase 2 (not Anthony questions, spikes): Hypernova full contract addresses and ABI availability, Propr payout contract and the exact payout chain (Propr says "onchain USDC", Payout Junction says Ethereum, our Competitors DB lists Hyperliquid as its venue), FundedHive's contract addresses, OWNIT program layout, Iceberg in-app wallet signing, Fuel signature verification, ERC-1271 support.

## 17. Acceptance

- [ ] Every card and stat in the UI shows a tier. T3 never appears in a headline stat, a board, or the Funded tab.
- [ ] No public response, log line, or error contains a full wallet, an email, or an API key.
- [ ] A Garuda trade card is built from a source id; a request carrying client-sent numbers is rejected.
- [ ] A trade with no stored stop shows R as "–", not 0.
- [ ] The Payouts tab and payout card are empty when there are no real payouts.
- [ ] A user with no linked accounts sees no external block. A linked account with all switches off shows nothing public.
- [ ] A wallet already linked to another profile cannot be linked again without a dispute.
- [ ] A firm without a reviewed payout address list cannot be linked.
- [ ] A Propr-style trading-scope API key is never accepted or stored.
- [ ] Copy trade and Stories do not appear anywhere in the UI.
- [ ] Share to X and Farcaster open the composer with the card link. Nothing is posted for the user.

## 18. Sources

Firm and venue facts (read 9–10 Dec 2026):

- Propr: [site](https://www.propr.xyz/), [transparency](https://www.propr.xyz/transparency), [API docs repo](https://github.com/XBorgLabs/propr-docs), [OpenAPI](https://propr.xyz/openapi.json), [developers](https://www.propr.xyz/developers)
- Iceberg: [docs home](https://docs.iceberg.cash/), [payout pool and transparency](https://docs.iceberg.cash/transparency), [request a payout](https://docs.iceberg.cash/payout-requests), [accounts and performance](https://docs.iceberg.cash/analytics), [wallet and checkout](https://docs.iceberg.cash/usdc-checkout), [get started](https://docs.iceberg.cash/getting-started)
- Hypernova: [smart contract docs](https://hypernova.xyz/docs/smart-contract), [API overview](https://hypernova.xyz/docs/api/overview.md), [Nova Score](https://hypernova.xyz/docs/nova-score.md), [doc index](https://hypernova.xyz/docs/llms.txt)
- FundedHive: [Payout Junction page](https://payoutjunction.com/firms/fundedhive), [PropCritic payout rules](https://propcritic.com/firms/fundedhive/payout-rules), [official statement on X](https://x.com/FundedHive/status/1996752980108808635)
- OWNIT: [what "on-chain" means](https://docs.ownit.xyz/trading/what-on-chain-means), [smart contract](https://docs.ownit.xyz/appendix/smart-contract)
- CarrotFunding: [transparency and onchain proofs](https://carrotfunding.io/docs/introduction/transparency-and-on-chain-proofs/)
- HyperPNL: [smart contracts](https://hyperpnl.gitbook.io/docs/architecture/smart-contracts.md)
- Vanta Trading: [verify](https://www.vantatrading.io/verify)
- Calibur: [rewards](https://docs.caliburprop.com/rewards/), [X post on payout-wallet whitelist](https://x.com/Calibur_prop)
- o2: [trading data API](https://docs.o2.app/api-endpoints/trading-data.html), [market data](https://docs.o2.app/api-endpoints/market-data.html), [parameters](https://docs.o2.app/parameters-reference), [SDKs](https://github.com/o2-exchange/sdks)
- Hyperliquid: [info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint), [API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)
- Payout Junction (third party, aggregate-only): [on-chain prop firms](https://payoutjunction.com/on-chain-prop-firms), [llms.txt](https://payoutjunction.com/llms.txt)
- Garuda Notion DBs read only: Competitors ([DB](https://app.notion.com/p/19d448dea3124e5eb04438e547484879)) and Prediction Market Prop Firms ([DB](https://app.notion.com/p/42a73540fdb981dcbf29eeb931f64b4f)). Nothing in them was edited.
