import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import type { Adapter } from "@solana/wallet-adapter-base";
import { SOLANA_RPC } from "./config";
import { ensureInjectedWallets } from "./injectedWallets";

/** Loads the Farcaster Solana provider only when the flag is on. Falls back to the normal wallet providers if it does not load. */
export function FarcasterWalletBoundary({ children, wallets }: { children: ReactNode; wallets: Adapter[] }) {
  const fallbackWallets = useMemo(() => ensureInjectedWallets(wallets), [wallets]);
  const [Provider, setProvider] = useState<ComponentType<{ endpoint: string; children: ReactNode }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void import("@farcaster/mini-app-solana")
      .then((m) => {
        if (live) setProvider(() => m.FarcasterSolanaProvider);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  if (!Provider || failed) {
    return (
      <ConnectionProvider endpoint={SOLANA_RPC}>
        <WalletProvider wallets={fallbackWallets} autoConnect>{children}</WalletProvider>
      </ConnectionProvider>
    );
  }
  return <Provider endpoint={SOLANA_RPC}>{children}</Provider>;
}
