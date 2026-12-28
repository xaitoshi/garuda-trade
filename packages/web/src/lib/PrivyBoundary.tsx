import { useCallback, useMemo, type ReactNode } from "react";
import { PrivyProvider, useDepositFunds, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useSignAndSendTransaction, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createDefaultRpcTransport, createSolanaRpc, createSolanaRpcFromTransport, createSolanaRpcSubscriptions } from "@solana/kit";
import type { Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { CARD_SANDBOX, EARLY_RPC, RPC_PROXY_URL, SOLANA_RPC } from "./config";
import { createProxyFirstTransport } from "./rpcFetch";
import { PrivyCtx, type PrivyState } from "./privyState";
import { privyChain, privySignOnly, wireTransaction } from "./privyTx";

const wsUrl = (http: string) => http.replace(/^http/, "ws");

function mainnetRpc() {
  if (!RPC_PROXY_URL) return createSolanaRpc(EARLY_RPC);
  const proxy = createDefaultRpcTransport({ url: RPC_PROXY_URL });
  const pub = createDefaultRpcTransport({ url: EARLY_RPC });
  return createSolanaRpcFromTransport(createProxyFirstTransport(proxy as never, pub as never) as never);
}

/** Loaded lazily (only when a Privy app id is known), so the Privy SDK stays out of the wallet-only bundle's startup path. */
export default function PrivyBoundary({ children, appId }: { children: ReactNode; appId: string }) {
  const config = useMemo(
    () => ({
      // Each one must also be switched on in the Privy dashboard. loginMethodsAndOrder decides what the first screen shows.
      loginMethods: ["email", "google", "discord", "wallet", "twitter", "github", "twitch", "farcaster", "passkey"] satisfies PrivyClientConfig["loginMethods"],
      loginMethodsAndOrder: {
        primary: ["email", "google", "discord", "phantom"],
        overflow: ["detected_solana_wallets", "solflare", "backpack", "twitter", "github", "twitch", "farcaster"],
      } satisfies PrivyClientConfig["loginMethodsAndOrder"],
      appearance: { walletChainType: "solana-only" as const, logo: "/logo-white.svg", theme: "dark" as const, accentColor: "#ff5f01" as const },
      // Email users get an embedded Solana wallet on first login. Users who connect an external wallet do not get a second one.
      embeddedWallets: { solana: { createOnLogin: "users-without-wallets" as const } },
      externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
      solana: {
        rpcs: {
          // The cluster the API checks out on (devnet; the API refuses mainnet). Add 'solana:mainnet' when that ships.
          "solana:devnet": { rpc: createSolanaRpc(SOLANA_RPC), rpcSubscriptions: createSolanaRpcSubscriptions(wsUrl(SOLANA_RPC)) },
          // Mainnet is used by the /early Beta Access mint only (a $1.69 USDC payment).
          // Requests go through Garuda's RPC proxy first and fall back to the public RPC. Subscriptions stay on the public socket (lazy; unused by checkout).
          "solana:mainnet": { rpc: mainnetRpc(), rpcSubscriptions: createSolanaRpcSubscriptions(wsUrl(EARLY_RPC)) },
        },
      },
    }),
    [],
  );
  return (
    <PrivyProvider appId={appId} config={config}>
      <Bridge>{children}</Bridge>
    </PrivyProvider>
  );
}

function Bridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { signAndSendTransaction } = useSignAndSendTransaction();
  const { signTransaction: privySign } = useSignTransaction();
  const { depositFunds } = useDepositFunds();

  const sendWith = useCallback(
    async (address: string, tx: Transaction, cluster: string, sponsor: boolean) => {
      const wallet = wallets.find((w) => w.address === address);
      if (!wallet) throw new Error("That wallet is not connected to Privy. Sign in again.");
      const transaction = wireTransaction(tx);
      const out = await signAndSendTransaction({ transaction, wallet, chain: privyChain(cluster), ...(sponsor ? { options: { sponsor: true } } : {}) });
      return bs58.encode(out.signature);
    },
    [wallets, signAndSendTransaction],
  );
  const sendTransaction = useCallback((address: string, tx: Transaction, cluster: string) => sendWith(address, tx, cluster, false), [sendWith]);
  const sendSponsoredTransaction = useCallback((address: string, tx: Transaction, cluster: string) => sendWith(address, tx, cluster, true), [sendWith]);
  const signTransaction = useCallback(
    async (address: string, tx: Transaction, cluster: string) => {
      const wallet = wallets.find((w) => w.address === address);
      if (!wallet) throw new Error("That wallet is not connected to Privy. Sign in again.");
      return privySignOnly((input) => privySign(input), wallet, tx, cluster);
    },
    [wallets, privySign],
  );
  // One funding window only. A second provider window after a failed or closed first one could make the buyer pay by card twice.
  const fundWithCard = useCallback(
    async (address: string, amountUsd: string) => {
      const result = await depositFunds({
        destination: { asset: "usdc", chain: "solana:mainnet", wallet: address },
        fiat: { source: { assets: ["usd"], defaultAsset: "usd" }, environment: CARD_SANDBOX ? "sandbox" : "production", defaultAmount: amountUsd },
      });
      return { status: result.status === "confirmed" ? ("confirmed" as const) : ("submitted" as const) };
    },
    [depositFunds],
  );

  const state = useMemo<PrivyState>(
    () => ({
      enabled: true,
      ready,
      authenticated,
      walletsReady,
      wallets: wallets.map((w) => ({
        address: w.address,
        embedded: w.standardWallet.name === "Privy",
      })),
      email: user?.email?.address,
      login: () => login(),
      logout: () => logout(),
      getAccessToken: () => getAccessToken(),
      sendTransaction,
      sendSponsoredTransaction,
      signTransaction,
      fundWithCard,
    }),
    [ready, authenticated, walletsReady, wallets, user, login, logout, getAccessToken, sendTransaction, sendSponsoredTransaction, signTransaction, fundWithCard],
  );
  return <PrivyCtx.Provider value={state}>{children}</PrivyCtx.Provider>;
}
