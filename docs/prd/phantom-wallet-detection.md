# PRD: Phantom and Solflare detection

Version 1.0 · 2026-12-18 · Owner: Garuda Markets web (`packages/web`)

The connect menu tells people to install Phantom or Solflare and reload, including on phones where the wallet app is already installed. This spec is the fix. It does not change checkout, payouts, or any live-money flag.

## 1. What is broken

`WalletRoot` passes `wallets = []` (or only the dev wallet) into `WalletProvider`. `@solana/wallet-adapter-react` 0.15.40 then shows whatever Wallet Standard registered. Nothing reads Phantom's injected provider (`window.phantom.solana`, or `window.solana` when `isPhantom === true`) or Solflare's (`window.solflare` when `isSolflare === true`).

`TopBar` and `AccountMenu` only list wallets whose ready state is `Installed` or `Loadable`. When Standard has not registered the extension, the list is empty and the menu says: "No Solana wallet found. Install Phantom or Solflare, then reload."

Mobile browsers do not get those injected objects from the Phantom or Solflare apps. iOS Chrome, iOS Safari, Android Chrome, and in-app browsers (including X) hit the same dead end even when the app is installed.

## 2. Desktop and extension browsers

A self-contained fallback in `packages/web/src/lib/injectedWallets.ts`, built on `@solana/wallet-adapter-base` (no new wallet-adapter wallet package):

| Wallet | Name | Provider |
| --- | --- | --- |
| Phantom | `Phantom` | `window.phantom.solana`, otherwise `window.solana` when `isPhantom === true` |
| Solflare | `Solflare` | `window.solflare` when `isSolflare === true` |

Each adapter supports `connect`, `disconnect`, `signTransaction`, `signAllTransactions`, `signMessage`, `sendTransaction`, `publicKey`, and `readyState`. `Installed` means the provider is on the page. `NotDetected` means it is not. `NotDetected` is what keeps the empty-menu copy on a desktop with no extension. The adapter listens for the provider's `accountChanged` and `disconnect` events.

`App` passes the adapters into `WalletProvider`. The fallback `WalletProvider` inside `FarcasterWalletBoundary` receives the same adapters (added there if the caller did not pass them).

### 2.1 One entry when Standard also registers

`useStandardWalletAdapters` (pulled in by `WalletProvider` in 0.15.40) keeps the Standard adapter and drops any explicit adapter with the same `name`. The fallbacks are named `Phantom` and `Solflare` so that filter removes them when Standard already registered that wallet.

The menu also dedupes by name. If both copies are still in the list, the Standard adapter (`standard === true`, or not the injected fallback) is the one shown.

### 2.2 Late injection

Extensions sometimes attach `window.phantom.solana` or `window.solflare` after the first paint. The adapters check immediately, on `window` `load` while the document is not `complete`, and on a short poll (250ms, five seconds). Opening the connect menu checks again. A `readyStateChange` event moves the row from hidden to `Installed` without a reload.

## 3. Mobile browsers

When the visible wallet list is empty and the user agent matches `/Android|iPhone|iPad|iPod/i`, the menu does not show the install-and-reload sentence. It shows a one-line hint, "Open this page inside your wallet app to connect.", and two links:

- **Open in Phantom** → `https://phantom.app/ul/browse/${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`
- **Open in Solflare** → `https://solflare.com/ul/v1/browse/${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`

`pageUrl` is the current page (`location.href`) and `origin` is `location.origin`, so a referral query is still there when the wallet's in-app browser opens. The links are same-tab navigations so the universal link can open the app.

This empty state is in the connect menu (`TopBar`, including the gate and challenges pages that reuse `WalletButton`) and in the account menu wallet list.

A desktop user agent with no wallet still sees the install-and-reload sentence. A phone whose in-app browser actually injected a wallet sees that wallet, not the deep links.

## 4. Out of scope

- Live-money flags, `.env`, secrets, checkout, and payouts.
- Deploying.
- Backpack, Privy, or the Farcaster Solana provider when that boundary loads.
- iPad desktop-mode user agents that identify as Macintosh. They do not match the mobile pattern above.

## 5. Tasks

1. Write the Phantom and Solflare fallback adapters, including late detection and provider events.
2. Pass them into both `WalletProvider`s (`App`, and the Farcaster boundary fallback).
3. Dedupe by name in the connect and account menus, preferring Wallet Standard.
4. On a mobile user agent with no visible wallet, show the Phantom and Solflare browse links instead of the reload sentence.
5. Cover injected Phantom, `window.solana` Phantom, Solflare, Standard-plus-injected dedupe, late injection, the desktop empty prompt, and the mobile URLs with tests in `packages/web/test/`.

## 6. Acceptance

1. Phantom installed as `window.phantom.solana` (or only as `window.solana` with `isPhantom === true`) is `Installed` and can connect, sign a message, and sign a transaction. Solflare with `isSolflare === true` does the same.
2. Standard and the injected fallback for the same name produce one menu row, and it is the Standard adapter when both objects are present.
3. A provider that appears after mount becomes `Installed` without a reload, including when the connect menu opens after the poll has stopped.
4. No wallet on a desktop user agent still shows "No Solana wallet found. Install Phantom or Solflare, then reload."
5. No wallet on an iPhone, iPad, or Android user agent shows Open in Phantom and Open in Solflare with the browse URLs in section 3, and does not show the reload sentence.
