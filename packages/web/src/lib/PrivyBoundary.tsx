import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Captcha, PrivyProvider, useDepositFunds, useLoginWithOAuth, usePrivy, useUser, type PrivyClientConfig } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useCreateWallet, useExportWallet, useSignAndSendTransaction, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createDefaultRpcTransport, createSolanaRpc, createSolanaRpcFromTransport, createSolanaRpcSubscriptions } from "@solana/kit";
import type { Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { CARD_SANDBOX, EARLY_RPC, RPC_PROXY_URL, SOLANA_RPC } from "./config";
import { createProxyFirstTransport } from "./rpcFetch";
import { type PrivyLoginMethod, type PrivyState } from "./privyState";
import { OAUTH_START_MS, createWalletWithRetry, linkedSolanaAddresses, startsWithin } from "./privyWallet";
import { privyChain, privySignOnly, wireTransaction } from "./privyTx";

const wsUrl = (http: string) => http.replace(/^http/, "ws");

function mainnetRpc() {
  if (!RPC_PROXY_URL) return createSolanaRpc(EARLY_RPC);
  const proxy = createDefaultRpcTransport({ url: RPC_PROXY_URL });
  const pub = createDefaultRpcTransport({ url: EARLY_RPC });
  return createSolanaRpcFromTransport(createProxyFirstTransport(proxy as never, pub as never) as never);
}

/**
 * Loaded lazily (only when a Privy app id is known), beside the page. It hands its state up with onState, which renders the
 * parent again: memo stops that from coming back here, or the two would update each other for ever.
 */
export default memo(PrivyBoundary);
function PrivyBoundary({ appId, onState }: { appId: string; onState: (s: PrivyState) => void }) {
  const config = useMemo(
    () => ({
      // Each one must also be switched on in the Privy dashboard. loginMethodsAndOrder decides what the first screen shows.
      loginMethods: ["email", "google", "discord", "wallet", "twitter", "github", "twitch", "farcaster", "passkey"] satisfies PrivyClientConfig["loginMethods"],
      loginMethodsAndOrder: {
        primary: ["email", "google", "discord", "phantom"],
        overflow: ["detected_solana_wallets", "solflare", "backpack", "twitter", "github", "twitch", "farcaster"],
      } satisfies PrivyClientConfig["loginMethodsAndOrder"],
      appearance: { walletChainType: "solana-only" as const, logo: "/logo-white.svg", theme: "#111112" as const, accentColor: "#ff5f01" as const },
      // Off on purpose. Privy's own "Creating your wallet" screen hangs for good when its iframe is not loaded yet, which is
      // usual right after the Google or Discord redirect. The bridge below creates the wallet instead, with retries.
      embeddedWallets: { solana: { createOnLogin: "off" as const } },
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
      <Bridge onState={onState} />
    </PrivyProvider>
  );
}

function Bridge({ onState }: { onState: (s: PrivyState) => void }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets: connected, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { exportWallet } = useExportWallet();
  const { initOAuth } = useLoginWithOAuth();
  const loginWith = useCallback(
    async (method: PrivyLoginMethod) => {
      if (method === "all") return login();
      if (method === "email") return login({ loginMethods: ["email"] });
      // Straight to Google or Discord, which leaves the page. Privy checks for bots first and may wait for good without
      // showing anything: then open its own window, where the check can be passed by hand.
      const left = await startsWithin(initOAuth({ provider: method }), OAUTH_START_MS);
      if (!left) login({ loginMethods: [method] });
    },
    [login, initOAuth],
  );
  const { refreshUser } = useUser();
  const linkedKey = linkedSolanaAddresses(user?.linkedAccounts).join(",");
  // Phantom can be connected in the browser without belonging to this account: the server refuses such a wallet.
  const wallets = useMemo(() => connected.filter((w) => linkedKey.split(",").includes(w.address)), [connected, linkedKey]);

  // An account made with email, Google or Discord has no wallet yet: give it one.
  const [creatingWallet, setCreatingWallet] = useState(false);
  const [walletError, setWalletError] = useState<string | undefined>();
  const triedFor = useRef<string | null>(null);
  const userId = user?.id;
  useEffect(() => {
    if (!authenticated) triedFor.current = null;
    if (!ready || !authenticated || !userId || linkedKey || triedFor.current === userId) return;
    triedFor.current = userId;
    setWalletError(undefined);
    setCreatingWallet(true);
    void createWalletWithRetry({ create: () => createWallet(), refresh: async () => linkedSolanaAddresses((await refreshUser()).linkedAccounts).length > 0 })
      .then((ok) => setWalletError(ok ? undefined : "Your wallet could not be created. Reload the page to try again."))
      .finally(() => setCreatingWallet(false));
  }, [ready, authenticated, userId, linkedKey, createWallet, refreshUser]);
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
      creatingWallet,
      walletError,
      wallets: wallets.map((w) => ({
        address: w.address,
        embedded: w.standardWallet.name === "Privy",
      })),
      email: user?.email?.address ?? user?.google?.email ?? user?.discord?.email ?? user?.github?.email ?? undefined,
      login: () => login(),
      loginWith,
      exportWallet: (address) => exportWallet({ address }),
      logout: () => logout(),
      getAccessToken: () => getAccessToken(),
      sendTransaction,
      sendSponsoredTransaction,
      signTransaction,
      fundWithCard,
    }),
    [ready, authenticated, walletsReady, creatingWallet, walletError, wallets, user, login, loginWith, exportWallet, logout, getAccessToken, sendTransaction, sendSponsoredTransaction, signTransaction, fundWithCard],
  );
  useEffect(() => onState(state), [state, onState]);
  // Captcha is invisible. Without it Privy refuses a sign-in started from our own buttons.
  return <Captcha />;
}
