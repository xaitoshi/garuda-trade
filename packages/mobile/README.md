# Garuda Mobile V1

Expo + Expo Router companion for Garuda. Dark-mode markets, trade, barracks, and profile. Checkout stays on the web (`https://garuda.markets`) — no Apple IAP.

## iOS Simulator (Mac)

```bash
pnpm install
cd packages/mobile && npx expo start --ios
```

Xcode and the iOS Simulator must already be installed. Demo Mode is on by default, so every tab works without a mobile wallet.

## API

The app talks to `EXPO_PUBLIC_GARUDA_API_URL` (default `https://garuda.markets/api`).

Local API override:

```bash
EXPO_PUBLIC_GARUDA_API_URL=http://localhost:3000 npx expo start --ios
```

Copy `.env.example` to `.env` if you want the override to persist.

## Scripts

```bash
pnpm --filter @garuda/mobile typecheck
pnpm --filter @garuda/mobile test
```
