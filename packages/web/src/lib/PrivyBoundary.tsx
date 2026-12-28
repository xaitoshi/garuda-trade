import { useCallback, useMemo, type ReactNode } from "react";
import { PrivyProvider, useDepositFunds, usePrivy } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useFundWallet, useSignAndSendTransaction, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createDefaultRpcTransport, createSolanaRpc, createSolanaRpcFromTransport, createSolanaRpcSubscriptions } from "@solana/kit";
import type { Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { EARLY_RPC, RPC_PROXY_URL, SOLANA_RPC } from "./config";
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

function fundingCluster(cluster: string): "solana:mainnet" | "solana:devnet" {
  return cluster.startsWith("mainnet") ? "solana:mainnet" : "solana:devnet";
}

/** Loaded lazily (only when a Privy app id is known), so the Privy SDK stays out of the wallet-only bundle's startup path. */
export default function PrivyBoundary({ children, appId }: { children: ReactNode; appId: string }) {
  const config = useMemo(
    () => ({
      loginMethods: ["email" as const, "wallet" as const],
      appearance: { walletChainType: "solana-only" as const, theme: "dark" as const, accentColor: "#ff5f01" as const },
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
  const { fundWallet } = useFundWallet();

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
  const fundWithCard = useCallback(
    async (address: string, amountUsd: string, cluster: string) => {
      try {
        const result = await depositFunds({
          destination: { asset: "usdc", chain: fundingCluster(cluster), wallet: address },
          fiat: {
            source: { assets: ["usd"], defaultAsset: "usd" },
            environment: "production",
            defaultAmount: amountUsd,
          },
        });
        return { status: result.status === "confirmed" ? ("confirmed" as const) : ("submitted" as const) };
      } catch (first) {
        // Older dashboard setups still expose the Solana fundWallet modal. Prefer depositFunds (Stripe + card).
        try {
          await fundWallet({
            address,
            options: {
              chain: fundingCluster(cluster),
              amount: amountUsd,
              asset: "USDC",
              defaultFundingMethod: "card",
            },
          });
          return { status: "submitted" as const };
        } catch {
          throw first instanceof Error ? first : new Error("Card funding was cancelled or is not available.");
        }
      }
    },
    [depositFunds, fundWallet],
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
