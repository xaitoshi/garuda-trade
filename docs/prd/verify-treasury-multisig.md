# PRD: Treasury multisig on /verify and /stats

Version 1.0 · 2026-12-31

Traders open `/verify` (https://garuda.markets/verify) to check rules and payouts, and `/stats` (https://garuda.markets/stats) for public counts. Both pages should show the Garuda treasury vault and its USDC balance.

## Goal

Publish the Garuda treasury vault so a stranger can copy the address and open it on Solscan. The same block appears on `/verify` and `/stats`. One component, one address constant.

## Vault

| Field | Value |
| --- | --- |
| Label | Garuda treasury |
| Vault address | `7QKjTW92diaNkjLmrUmMsZfrQJdxsoTEUUg6DYvXqZYd` |
| Explorer | https://solscan.io/account/7QKjTW92diaNkjLmrUmMsZfrQJdxsoTEUUg6DYvXqZYd |

The address lives in one module, `packages/rules/src/treasury.ts`. Pages, the explorer URL, and the API balance read import that module. The address is not copied into page files.

## What each page shows

The block is a panel in the existing `/verify` and `/stats` style:

- Heading: Garuda treasury
- USDC amount as the large stat, in the style of the `/stats` tiles, when the live read succeeds
- SOL as a smaller secondary line
- The full vault address, wrapping on a narrow screen
- A **Copy address** button
- A Solscan link to the vault

`/verify` already loads live payout and reserve data. `/stats` already loads live counts. The treasury block may also show the vault's USDC and SOL balances. The API reads those from public Solana RPC (`GET /treasury`), read-only and cached for 60 seconds. The browser does not call RPC itself: public RPC rejects browser Origin requests. If the RPC call fails, the address and links stay, the page says the balance is unavailable, and it does not invent a balance. A static address with a link is enough if the live read is skipped.

Balances, when shown, come only from that RPC response. Zero is allowed only when the chain returned zero. A failed read is "unavailable", never a made-up figure.

## Scope

In:

- Shared treasury component used by `/verify` and `/stats`
- One published constant for the vault address and Solscan URL
- Optional cached public RPC balance read on the API, with graceful fallback
- A short unit test that the constant, URL, and failed-read fallback stay honest

Out:

- Other `/verify` or `/stats` sections, layout, or unrelated styles
- Secrets, signer keys, live-money flags, mainnet transactions
- Database migrations
- Changing the existing reserve panel (`GARUDA_RESERVE_ADDRESS`)
- Admin, payout execution, or Squads proposal flow

## Acceptance

- `/verify` and `/stats` both show the treasury block with the vault address, copy button, and Solscan link
- The address is defined once
- Desktop 1440×900 and mobile 390×844 render without horizontal overflow (`document.documentElement.scrollWidth <= innerWidth`)
- Web typecheck and build pass
