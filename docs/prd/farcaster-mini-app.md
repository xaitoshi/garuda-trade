# PRD: Farcaster mini app

Version 1.0 · 2026-12-07 · Owner: Anthony, Farcaster [@xaitoshi](https://farcaster.xyz/xaitoshi) (FID 1490687). He owns the mini app and will host the Garuda channel.

This document is the spec. Implementation follows it. A mini app is a web page that Farcaster clients open inside their own frame. The page carries an `fc:miniapp` meta tag. The signed manifest is hosted by Farcaster. The production web server 307-redirects `/.well-known/farcaster.json` to that hosted file. This repo does not ship a copy.

Spec used here:

- Manifest vs embed: https://miniapps.farcaster.xyz/docs/guides/manifest-vs-embed
- Embed schema and `launch_miniapp`: https://miniapps.farcaster.xyz/docs/guides/sharing
- Solana wallet: https://miniapps.farcaster.xyz/docs/guides/solana
- SDK: `@farcaster/miniapp-sdk` (`sdk.actions.ready()` hides the splash screen)

## 1. Goals

1. A stranger can open a Garuda URL inside a Farcaster client and see a verified result: a closed trade, a trader, a payout, challenge progress, or the weekly leaderboard. Every number comes from this deployment's ledger. An empty ledger is an empty screen.
2. Each of those URLs is shareable. The HTML response includes an `fc:miniapp` embed whose image is a 3:2 picture rendered by us from the same numbers.
3. A trader can start a paid challenge with the existing USDC checkout, using the Farcaster Solana wallet when that path is switched on.
4. The app calls `sdk.actions.ready()` on load so the client can dismiss its splash screen.

## 2. Out of scope

**Copy trading is not in this MVP.** There is no copy-trade button, deep link, or call to action on any mini app screen, and none in the embed button. A later version may add a deep link back to garuda.markets for copy trade. This version does not design it, stub it, or leave a hidden control for it.

Also out of scope:

- Sending notifications. The webhook stores tokens and does not call the notification URL.
- "Add mini app" prompts.
- A manifest file in this repo. Anthony's hosted manifest is already signed for `garuda.markets` (section 8).
- Changing checkout server logic, payout execution, or any live-money flag (`FUNDED_LIVE_ROUTING`, `ROUTING_ENABLED`, `CHECKOUT_MAINNET`, `EARLY_MINT_ENABLED`, `payouts.enabled`, and the rest).
- Vercel Analytics on mini app screens.
- Invented or seeded public stats. Dev-only preview data, if any, stays out of these routes.

## 3. Screens

The viewport is the Farcaster web frame: **424px wide**, mobile first. Palette, type, and mark are in section 6.

| Route | What it shows |
| --- | --- |
| `/m` | Home. Links to the leaderboard and to start a challenge. No sample numbers. |
| `/m/trade/:id` | One closed trade on a **listed**, non-demo account. Pair (the stored symbol), side (long or short), R or an em dash, net P&L, account size, Challenge or Funded, and proof. |
| `/m/trader/:handle` | Win rate, average R, paid payouts, funded-account count, and a follow / open-on-Garuda action. |
| `/m/payout/:id` | One payout from the public ledger: amount, status, time, and the transaction link when a signature is stored. |
| `/m/challenge/:id` | Path to Funded on a listed evaluation, or funded scaling progress on a listed funded account. |
| `/m/leaderboard` | Listed accounts ranked by **sum of R over the rolling 7 days**. |
| `/m/start` | Start a challenge. The web app mounts the existing USDC checkout here. |
| `/m/share` | Cast share target (`castShareUrl`). Shows "Shared to Garuda" and a link home. Reads the shared cast from the query string and, in a client, from `sdk.context`. Nothing is stored. |

A well-formed id or handle with nothing public to show is an empty state, not a made-up card. The page still returns the embed so a cast of that URL does not break. Malformed ids are a 404.

Trade id is the fill id (`fill_<challengeId>_<seq>`). Only fills that closed size are trades.

### 3.1 What "verified" means

The card is assembled on the server from `ChallengeStore` (and the payout store, for payout cards). The browser does not supply the numbers.

- **P&L** is the fill's gross realized P&L minus the fee allocated to the closed size (`fee * closedSize / size`).
- **R** is that net P&L divided by initial risk. Initial risk is `|entry − stop| × closed size`. Entry is reconstructed from the gross realized P&L and the fill price (the engine stores gross P&L before fees). The stop is the closing order's trigger, when that order is a stop, otherwise the stop stored on the entry order that opened the position. If neither is stored, **R is null**. The card shows an em dash. The leaderboard omits that trade. It is not scored as zero.
- **Proof** is a venue fill from funded-live `publicFills` when the symbol, size, price, and time match that fill. The card links the signature (Solana explorer, devnet, the same helper `/verify` uses). Otherwise the card says the fill was simulated against the Phoenix book and shows no transaction link.
- **Listing.** Trades and progress are public only when `listing.listed` is true and the tier is not demo. The same rule as the existing leaderboard, extended to evaluations so a listed challenge can share a trade. Wallets are never rendered, even when `showWallet` is on. Emails are never rendered.

### 3.2 Trader handles

The data model has a knight name and a wallet. It has no public handle and no Farcaster id.

Minimal addition, behind the accounts that already exist:

- Table `trader_handles`: `handle` (primary key), `wallet` (unique), optional `fid`, `updated_at`.
- Handle shape: `^[a-z0-9_]{2,20}$`, stored lowercase.
- `PUT /account/handle` with `{ handle, fid? }`. The wallet is the signed-in session. In open dev mode (auth off) the body may carry `wallet`, the same way checkout already does. The response is `{ handle, fid, updatedAt }`. It does not echo the wallet.
- A second wallet cannot take a handle that is already stored (`409 handle_taken`).
- `/m/trader/:handle` loads that row, then the listed non-demo challenges for that wallet. Win rate is winning closes over all closes (null when there are none). Average R is the mean of closes whose R is known (null when none are). Payouts are the sum of `paid` rows on those listed accounts. When the payout service is not configured, payouts are null and the page says the ledger is not connected, rather than showing `$0`. Funded accounts are the count of listed funded accounts for that wallet.
- **Follow** is shown only when `fid` is set. The button calls `sdk.actions.viewProfile({ fid })`. **Open on Garuda** links to `/a/:id` on the public origin for one of the trader's listed accounts (the first funded account, otherwise the first listed account). No fid means there is no follow button.

### 3.3 Leaderboard

Window: the 7 × 24 hours ending at request time. Rank: sum of known R on closes inside the window, descending. Accounts with no such R are absent. The page says the window and the rule in one sentence so a quiet week is not mistaken for a broken board.

### 3.4 Payout card

Same fields as a `/verify` ledger row: id, amount, status, created time, paid time, signature, explorer URL. No wallet, no email. Knight name is included only when that challenge is listed.

### 3.5 Challenge progress

Listed evaluation: the four Path to Funded gates from `fundedProgress` and `dailyLedger` (the same functions the engine uses). Target, flat book, trading days, best-day share. A null best-day share stays null.

Listed funded account: level, size, profit since the last level-up, and payouts since that level-up. Profit since the level-up is fills net of fees minus funding, from the scaling cursors (`fillsFrom` / `fundingFrom`), which is the engine's formula. At the Ascended cap the page says so and does not invent a next level.

## 4. Data and API

HTML is the default for the page routes. `Accept: application/json` returns the same view the HTML was built from, so the web app can render it without a second definition of the numbers.

| Method | Path | Body |
| --- | --- | --- |
| GET | `/.well-known/farcaster.json` | 307 to the hosted manifest. Not a local file. |
| POST | `/webhook` | Farcaster mini app events. Public URL `https://garuda.markets/api/webhook` (nginx strips `/api`). |
| GET | `/m`, `/m/trade/:id`, `/m/trader/:handle`, `/m/payout/:id`, `/m/challenge/:id`, `/m/leaderboard`, `/m/start` | HTML, or JSON when asked. |
| GET | `/m/og/<screen>.png` | PNG, 1200×800, RGB, no alpha. |
| GET | `/m/icon.png` | 1024×1024 RGB, no alpha. |
| GET | `/m/splash.png` | 200×200 RGB. |
| PUT | `/account/handle` | Claim or change the signed-in wallet's handle. |

The `/m` home embed image is the static file `packages/web/public/miniapp-home.png`, served at `https://garuda.markets/miniapp-home.png` (Ascended knight, not the generated stats card). Other image routes: `/m/og/trade/:id.png`, `/m/og/trader/:handle.png`, `/m/og/payout/:id.png`, `/m/og/challenge/:id.png`, `/m/og/leaderboard.png`, `/m/og/start.png`, `/m/og/share.png`.

Embeds, launch URLs, and OG image URLs use `MINIAPP_ORIGIN` when set, otherwise `GARUDA_PUBLIC_URL` with a trailing `/api` removed (`https://garuda.markets/api` → `https://garuda.markets`). `GARUDA_PUBLIC_URL` itself is unchanged and still feeds knight NFT metadata. No new variable is required on deploy.

The weekly board and the trade cards call `store.list()`, the same full read the existing `/leaderboard` does.

## 5. Embed and manifest

Every mini app HTML response includes:

```html
<meta name="fc:miniapp" content="<json>" />
```

The JSON is version `"1"`, an absolute `imageUrl` no longer than 1024 characters, and `button.action.type` `"launch_miniapp"`. `button.title` is at most 32 characters. `button.action.name` is `"Garuda"`. `button.action.url` is the absolute page URL. Splash image and splash background (`#08090a`) are set. A matching `fc:frame` tag with `launch_frame` is included for older clients.

The document also loads the SDK and calls `sdk.actions.ready()`:

```html
<script type="module">
  import { sdk } from "https://esm.sh/@farcaster/miniapp-sdk@0.4.0";
  sdk.actions.ready();
</script>
```

The React shell calls the same method from the installed package.

The manifest is **hosted**, not stored in this repo. There is no `packages/web/public/.well-known/farcaster.json`, so a static file cannot shadow the redirect.

```
https://api.farcaster.xyz/miniapps/hosted-manifest/01a24f26-4fb9-57c2-333c-2d1b9f6bb094
```

Owner (`FARCASTER_OWNER`): @xaitoshi, FID `1490687`, domain `garuda.markets`. The hosted file is already signed for that account and that domain. The home screen offers his profile. His manifest sets `castShareUrl` to `https://garuda.markets/m/share` and `webhookUrl` to `https://garuda.markets/api/webhook`.

`POST /webhook` accepts `miniapp_added`, `miniapp_removed`, `notifications_enabled`, and `notifications_disabled`. `@farcaster/miniapp-node` checks the JSON Farcaster Signature (ed25519 over the header and payload). When `NEYNAR_API_KEY` is set, the app key is also checked against the hub. A bad signature is 401. A token from an add or enable event is stored in `farcaster_notification_tokens` (migration `022`). A remove or disable event marks that fid's tokens disabled. The response is `{ "ok": true }` and does not echo the token. Nothing is sent.

### Production nginx

Not applied by this change. The API is `127.0.0.1:4500`. `/api/` is already proxied with the prefix stripped, so `POST /api/webhook` reaches `POST /webhook` with no extra rule. `/m` HTML and `/m/og` images need the ledger, so they go to the API. The manifest redirect stays on the web server.

```nginx
location = /.well-known/farcaster.json {
    return 307 https://api.farcaster.xyz/miniapps/hosted-manifest/01a24f26-4fb9-57c2-333c-2d1b9f6bb094;
}

location = /m {
    proxy_pass http://127.0.0.1:4500/m;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /m/og/ {
    proxy_pass http://127.0.0.1:4500;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /m/ {
    proxy_pass http://127.0.0.1:4500;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## 6. Design

Mini app screens use this palette and nothing louder:

| Token | Hex |
| --- | --- |
| Ink | `#08090a` |
| Ink 2 | `#121314` |
| Panel | `#18181b` |
| Line | `#2c2d30` |
| Mute | `#9a9a9a` |
| Bone | `#f2f0ec` |
| Fire | `#ff5f01` |

Fire is the accent (the top rule, the primary button, the eyebrow). It is not a fill for large areas. Type is Inter. The mark is `/brand/garuda-mark.svg`, the same asset as the site header, inlined on the server-rendered pages so the card does not depend on a second host.

The share image is the same palette, 3:2, drawn on the server (no browser, no native canvas). It does not invent a figure the JSON view does not have.

Display type on these images, and on mini app headings and big figures, is the site's dotted face: **Geist Pixel Circle** (`packages/web/public/fonts/GeistPixel-Circle.woff2`), the same file `pilot-theme.css` loads as `--display`. Body copy stays Inter.

### Manifest images

These four files ship in `packages/web/public` and are served at the site root. The hosted manifest should point at them:

| File | Size | URL |
| --- | --- | --- |
| `icon.png` | 1024×1024 RGB, no alpha | `https://garuda.markets/icon.png` |
| `splash.png` | 200×200, mark on `#08090a` | `https://garuda.markets/splash.png` |
| `miniapp-embed.png` | 1200×800, “Garuda” and “Tame the Phoenix” | `https://garuda.markets/miniapp-embed.png` |
| `og.png` | 1200×630, same lockup for og and hero | `https://garuda.markets/og.png` |

The mark is `packages/web/public/brand/garuda-mark.svg`. Ground is `#08090a`. `splashBackgroundColor` stays `#08090a`.

## 7. Start a challenge

`/m/start` in the web app renders the existing challenge checkout: tier choice, `usePurchase`, `payQuote`, `confirmPayment`, and `CheckoutTransition`. Server purchase routes are unchanged.

The Farcaster Solana wallet is **off** unless the web build sets `VITE_FARCASTER_WALLET=1`.

- **Off (default).** `/m/start` uses the same `ConnectionProvider` and `WalletProvider` as the rest of the site. Paying works the way `/challenges` already works. The page says the Farcaster wallet is off.
- **On.** `/m/start` mounts `FarcasterSolanaProvider` from `@farcaster/mini-app-solana` in place of those two providers, which is what the Solana guide specifies. `useWallet()` then sees the Farcaster wallet, and the existing `paySigner` path sends the same `transferChecked` as every other checkout. If the package fails to load, the page falls back to the default providers and still does not change the server.

The flag is a web build flag. It is not read by the API. It does not change `CHECKOUT_MAINNET` or any other server flag.

Waitlist email forms are not shown inside the mini app. A waitlisted tier links out to `/challenges` on the site.

Signing in is still required before `payQuote` will take a wallet. The Farcaster wallet has to sign the existing nonce message. That step is not rewritten here. See section 8.

## 8. Open questions

1. **Manifest.** Signed and hosted. The remaining step is applying the nginx redirect and the `/m` proxy in section 5. This change does not deploy them.
2. **Domain.** Embed HTML and PNG routes are on the API. Until the snippet in section 5 is applied, a crawler that only receives the Vite `index.html` will not see a per-page embed.
3. **Wallet flow.** With the flag on, the provider switch is in place and the server checkout is untouched. It is unproven against a real Farcaster client: the wallet must both register over Wallet Standard and sign the Garuda nonce. Until that is tried in Warpcast (or another client), the flag stays off. Privy, when the user already has a Privy session, remains the payer, which is the existing rule.

## 9. Task breakdown

1. This PRD.
2. `trader_handles` migration, in-memory store, Postgres store, `PUT /account/handle`.
3. Pure views: closed trade, R, proof match, trader snapshot, payout card, progress card, weekly board. Empty when the input is empty.
4. Embed builder, HTML pages, PNG renderer, manifest, `sdk.actions.ready()` on each page.
5. Fastify routes on the API. No change to purchase or payout execution.
6. Web routes under `/m`, checkout reused on `/m/start`, `VITE_FARCASTER_WALLET` default off, no Vercel Analytics on `/m`.
7. Tests for the routes, the embed schema, the empty states, and the wallet-not-in-the-body rule.
8. Screenshots at 424px of each screen, plus one share image.

## 10. Acceptance

- [ ] `docs/prd/farcaster-mini-app.md` is this file, and copy trading is listed only under out of scope.
- [ ] `GET /m/trade/:id` for a listed account's closing fill returns pair, side, R or null, P&L, account size, Challenge or Funded, and either a venue link or an explicit simulated proof.
- [ ] An unlisted account's fill is an empty state. The response body does not contain the wallet.
- [ ] A trade with no stored stop has `r: null` and does not appear on the weekly board.
- [ ] `/m/leaderboard` ranks listed accounts by sum of known R in the rolling 7 days and is empty when there is none.
- [ ] `/m/trader/:handle` is empty until a handle is claimed. The claim response and the public page omit the wallet. Payouts are null when the payout service is off.
- [ ] `/m/payout/:id` and `/m/challenge/:id` follow the same embed pattern and the same privacy rule.
- [ ] Every HTML page's `fc:miniapp` tag parses as version `"1"`, with `imageUrl` and `button.action.type` `"launch_miniapp"`. The share image is a 1200×800 PNG.
- [ ] There is no static `farcaster.json`. `GET /.well-known/farcaster.json` is a 307 to the hosted manifest. `POST /webhook` verifies the signature, stores or disables tokens, and sends nothing. `/m/share` shows a shared cast and links home.
- [ ] `/m/start` reuses the existing checkout. `VITE_FARCASTER_WALLET` defaults off. No server checkout file and no live-money flag is modified.
- [ ] No mini app screen contains a copy-trade control.
- [ ] Existing tests stay green.
