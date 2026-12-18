import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletReadyState, type Adapter } from "@solana/wallet-adapter-base";
import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import {
  INJECTED_DETECT_INTERVAL_MS,
  INJECTED_DETECT_WINDOW_MS,
  MOBILE_WALLET_HINT,
  NO_SOLANA_WALLET_PROMPT,
  OPEN_IN_PHANTOM,
  OPEN_IN_SOLFLARE,
  PhantomInjectedAdapter,
  SolflareInjectedAdapter,
  connectMenuModel,
  ensureInjectedWallets,
  phantomBrowseUrl,
  refreshInjectedWallets,
  resetInjectedWalletDetection,
  solflareBrowseUrl,
  visibleWallets,
} from "../src/lib/injectedWallets";

const PAGE = "https://garuda.markets/terminal";
const ORIGIN = "https://garuda.markets";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

type Handler = (payload?: unknown) => void;

function mockProvider(publicKey: PublicKey, flags: { isPhantom?: boolean; isSolflare?: boolean } = {}) {
  const handlers = new Map<string, Set<Handler>>();
  const provider = {
    isPhantom: flags.isPhantom,
    isSolflare: flags.isSolflare,
    publicKey: null as PublicKey | null,
    isConnected: false,
    connect: vi.fn(async () => {
      provider.isConnected = true;
      provider.publicKey = publicKey;
      return { publicKey };
    }),
    disconnect: vi.fn(async () => {
      provider.isConnected = false;
      provider.publicKey = null;
      provider.emit("disconnect");
    }),
    signTransaction: vi.fn(async <T>(tx: T) => tx),
    signAllTransactions: vi.fn(async <T>(txs: T[]) => txs),
    signMessage: vi.fn(async (message: Uint8Array) => ({ signature: Uint8Array.from([message.length, 4, 2]) })),
    signAndSendTransaction: vi.fn(async () => ({ signature: "signed-and-sent" })),
    on(event: string, handler: Handler) {
      const set = handlers.get(event) ?? new Set<Handler>();
      set.add(handler);
      handlers.set(event, set);
    },
    off(event: string, handler: Handler) {
      handlers.get(event)?.delete(handler);
    },
    emit(event: string, payload?: unknown) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
    },
  };
  return provider;
}

function installBrowser(readyState = "complete") {
  const listeners = new Map<string, Set<() => void>>();
  const win = {
    addEventListener(type: string, fn: () => void) {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: { type: string }) {
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn();
    },
    phantom: undefined as { solana?: ReturnType<typeof mockProvider> } | undefined,
    solana: undefined as ReturnType<typeof mockProvider> | undefined,
    solflare: undefined as ReturnType<typeof mockProvider> | undefined,
  };
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { readyState });
  return win;
}

function listed(adapters: Adapter[]) {
  return adapters.map((adapter) => ({ adapter, readyState: adapter.readyState }));
}

/** The merge in @solana/wallet-standard-wallet-adapter-react useStandardWalletAdapters, which WalletProvider calls. */
function mergeLikeWalletAdapterReact<T extends { name: string }>(standard: T[], explicit: T[]): T[] {
  return [
    ...standard,
    ...explicit.filter(({ name }) => !standard.some((standardAdapter) => standardAdapter.name === name)),
  ];
}

afterEach(() => {
  resetInjectedWalletDetection();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Phantom injected provider", () => {
  it("detects window.phantom.solana, connects, and signs a message and a transaction", async () => {
    const win = installBrowser();
    const phantomKey = Keypair.generate().publicKey;
    const otherKey = Keypair.generate().publicKey;
    const phantom = mockProvider(phantomKey, { isPhantom: true });
    const legacy = mockProvider(otherKey, { isPhantom: true });
    win.phantom = { solana: phantom };
    win.solana = legacy;

    const adapter = new PhantomInjectedAdapter();
    expect(adapter.name).toBe("Phantom");
    expect(adapter.readyState).toBe(WalletReadyState.Installed);

    const connected: PublicKey[] = [];
    adapter.on("connect", (publicKey) => connected.push(publicKey));
    await adapter.connect();
    expect(phantom.connect).toHaveBeenCalledOnce();
    expect(legacy.connect).not.toHaveBeenCalled();
    expect(adapter.publicKey?.equals(phantomKey)).toBe(true);
    expect(connected[0]?.equals(phantomKey)).toBe(true);

    const message = new TextEncoder().encode("garuda");
    const signature = await adapter.signMessage(message);
    expect(Array.from(signature)).toEqual([message.length, 4, 2]);

    const tx = new Transaction();
    const signed = await adapter.signTransaction(tx);
    expect(signed).toBe(tx);
    expect(phantom.signTransaction).toHaveBeenCalledWith(tx);

    const batch = await adapter.signAllTransactions([tx]);
    expect(batch).toEqual([tx]);

    const connection = {
      commitment: "confirmed",
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    } as unknown as Connection;
    expect(await adapter.sendTransaction(tx, connection)).toBe("signed-and-sent");

    const next = Keypair.generate().publicKey;
    phantom.emit("accountChanged", next);
    expect(adapter.publicKey?.equals(next)).toBe(true);

    const disconnected: string[] = [];
    adapter.on("disconnect", () => disconnected.push("disconnect"));
    phantom.emit("disconnect");
    expect(adapter.publicKey).toBeNull();
    expect(disconnected).toEqual(["disconnect"]);
  });

  it("falls back to window.solana when isPhantom is true", async () => {
    const win = installBrowser();
    win.solana = mockProvider(Keypair.generate().publicKey, { isPhantom: false });
    const missed = new PhantomInjectedAdapter();
    expect(missed.readyState).toBe(WalletReadyState.NotDetected);

    resetInjectedWalletDetection();
    const key = Keypair.generate().publicKey;
    win.solana = mockProvider(key, { isPhantom: true });
    const adapter = new PhantomInjectedAdapter();
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
    await adapter.connect();
    expect(adapter.publicKey?.equals(key)).toBe(true);
    const tx = new Transaction();
    expect(await adapter.signTransaction(tx)).toBe(tx);
    const message = Uint8Array.from([1, 2, 3, 4]);
    expect(Array.from(await adapter.signMessage(message))).toEqual([message.length, 4, 2]);
  });
});

describe("Solflare injected provider", () => {
  it("detects window.solflare when isSolflare is true, connects, and signs", async () => {
    const win = installBrowser();
    win.solflare = mockProvider(Keypair.generate().publicKey, { isSolflare: false });
    expect(new SolflareInjectedAdapter().readyState).toBe(WalletReadyState.NotDetected);

    resetInjectedWalletDetection();
    const key = Keypair.generate().publicKey;
    const provider = mockProvider(key, { isSolflare: true });
    win.solflare = provider;
    const adapter = new SolflareInjectedAdapter();
    expect(adapter.name).toBe("Solflare");
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
    await adapter.connect();
    expect(adapter.publicKey?.equals(key)).toBe(true);
    const tx = new Transaction();
    expect(await adapter.signTransaction(tx)).toBe(tx);
    expect(provider.signTransaction).toHaveBeenCalledWith(tx);
    const message = Uint8Array.from([9, 8, 7]);
    expect(Array.from(await adapter.signMessage(message))).toEqual([message.length, 4, 2]);
  });
});

describe("Wallet Standard dedupe", () => {
  it("keeps a single Phantom when Standard and the injected provider are both present", () => {
    const fromWeb = createRequire(new URL("../package.json", import.meta.url));
    const reactEntry = fromWeb.resolve("@solana/wallet-adapter-react");
    const nested = createRequire(reactEntry);
    const entry = nested.resolve("@solana/wallet-standard-wallet-adapter-react");
    const source = readFileSync(join(dirname(entry), "useStandardWalletAdapters.js"), "utf8");
    expect(source).toContain("...standardAdapters");
    expect(source).toContain("standardAdapter.name === name");

    const standard = { name: "Phantom", standard: true as const };
    const phantom = new PhantomInjectedAdapter();
    const solflare = new SolflareInjectedAdapter();
    const merged = mergeLikeWalletAdapterReact<{ name: string }>([standard], [phantom, solflare]);
    expect(merged.map((adapter) => adapter.name)).toEqual(["Phantom", "Solflare"]);
    expect(merged[0]).toBe(standard);

    const visible = visibleWallets([
      { adapter: phantom, readyState: WalletReadyState.Installed },
      { adapter: { name: "Phantom", standard: true }, readyState: WalletReadyState.Installed },
      { adapter: solflare, readyState: WalletReadyState.Installed },
    ]);
    expect(visible.map((wallet) => wallet.adapter.name)).toEqual(["Phantom", "Solflare"]);
    expect(visible[0]?.adapter).toMatchObject({ standard: true });
    expect(visible[0]?.adapter).not.toBe(phantom);

    const menu = connectMenuModel({
      wallets: visible,
      userAgent: DESKTOP,
      pageUrl: PAGE,
      origin: ORIGIN,
    });
    expect(menu.wallets).toHaveLength(2);
    expect(menu.wallets.filter((wallet) => wallet.adapter.name === "Phantom")).toHaveLength(1);
    expect(menu.emptyPrompt).toBeNull();
    expect(menu.mobile).toBeNull();
  });
});

describe("late injection", () => {
  it("becomes Installed on window load", () => {
    const win = installBrowser("interactive");
    const adapter = new PhantomInjectedAdapter();
    const states: WalletReadyState[] = [];
    adapter.on("readyStateChange", (state) => states.push(state));
    expect(adapter.readyState).toBe(WalletReadyState.NotDetected);
    win.phantom = { solana: mockProvider(Keypair.generate().publicKey, { isPhantom: true }) };
    win.dispatchEvent({ type: "load" });
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
    expect(states).toEqual([WalletReadyState.Installed]);
  });

  it("becomes Installed during the short poll", async () => {
    vi.useFakeTimers();
    const win = installBrowser();
    const adapter = new PhantomInjectedAdapter();
    expect(adapter.readyState).toBe(WalletReadyState.NotDetected);
    win.phantom = { solana: mockProvider(Keypair.generate().publicKey, { isPhantom: true }) };
    await vi.advanceTimersByTimeAsync(INJECTED_DETECT_INTERVAL_MS);
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
  });

  it("becomes Installed when the connect menu opens after the poll has stopped", async () => {
    vi.useFakeTimers();
    const win = installBrowser();
    const adapter = new SolflareInjectedAdapter();
    await vi.advanceTimersByTimeAsync(INJECTED_DETECT_WINDOW_MS);
    expect(adapter.readyState).toBe(WalletReadyState.NotDetected);
    win.solflare = mockProvider(Keypair.generate().publicKey, { isSolflare: true });
    expect(adapter.readyState).toBe(WalletReadyState.NotDetected);
    refreshInjectedWallets();
    expect(adapter.readyState).toBe(WalletReadyState.Installed);
  });
});

describe("empty wallet menu", () => {
  it("shows the install prompt on desktop when nothing is detected", () => {
    const menu = connectMenuModel({
      wallets: listed(ensureInjectedWallets([])),
      userAgent: DESKTOP,
      pageUrl: PAGE,
      origin: ORIGIN,
    });
    expect(menu.wallets).toEqual([]);
    expect(menu.emptyPrompt).toBe("No Solana wallet found. Install Phantom or Solflare, then reload.");
    expect(menu.emptyPrompt).toBe(NO_SOLANA_WALLET_PROMPT);
    expect(menu.mobile).toBeNull();
  });

  it("shows Phantom and Solflare deep links on mobile instead of the reload prompt", () => {
    expect(phantomBrowseUrl(PAGE, ORIGIN)).toBe(
      "https://phantom.app/ul/browse/https%3A%2F%2Fgaruda.markets%2Fterminal?ref=https%3A%2F%2Fgaruda.markets",
    );
    expect(solflareBrowseUrl(PAGE, ORIGIN)).toBe(
      "https://solflare.com/ul/v1/browse/https%3A%2F%2Fgaruda.markets%2Fterminal?ref=https%3A%2F%2Fgaruda.markets",
    );

    for (const userAgent of [IPHONE_CHROME, IPAD, ANDROID]) {
      const menu = connectMenuModel({
        wallets: listed([new PhantomInjectedAdapter(), new SolflareInjectedAdapter()]),
        userAgent,
        pageUrl: PAGE,
        origin: ORIGIN,
      });
      expect(menu.wallets).toEqual([]);
      expect(menu.emptyPrompt).toBeNull();
      expect(menu.mobile).toEqual({
        hint: MOBILE_WALLET_HINT,
        phantom: { label: OPEN_IN_PHANTOM, href: phantomBrowseUrl(PAGE, ORIGIN) },
        solflare: { label: OPEN_IN_SOLFLARE, href: solflareBrowseUrl(PAGE, ORIGIN) },
      });
    }
  });

  it("shows the injected wallet on a phone when the in-app browser actually injected one", () => {
    const win = installBrowser();
    win.phantom = { solana: mockProvider(Keypair.generate().publicKey, { isPhantom: true }) };
    const adapter = new PhantomInjectedAdapter();
    const menu = connectMenuModel({
      wallets: listed([adapter, new SolflareInjectedAdapter()]),
      userAgent: IPHONE_CHROME,
      pageUrl: PAGE,
      origin: ORIGIN,
    });
    expect(menu.wallets.map((wallet) => wallet.adapter.name)).toEqual(["Phantom"]);
    expect(menu.mobile).toBeNull();
    expect(menu.emptyPrompt).toBeNull();
  });
});

describe("wallet provider wiring", () => {
  it("adds each fallback once, including when the Farcaster boundary is given the same list", () => {
    const dev = { name: "Garuda Dev Wallet" } as Adapter;
    const withDev = ensureInjectedWallets([dev]);
    expect(withDev.map((adapter) => adapter.name)).toEqual(["Garuda Dev Wallet", "Phantom", "Solflare"]);
    expect(ensureInjectedWallets(withDev)).toBe(withDev);

    const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
    const farcaster = readFileSync(new URL("../src/lib/farcasterWallet.tsx", import.meta.url), "utf8");
    const topBar = readFileSync(new URL("../src/components/TopBar.tsx", import.meta.url), "utf8");
    const account = readFileSync(new URL("../src/components/AccountMenu.tsx", import.meta.url), "utf8");
    expect(app).toContain("ensureInjectedWallets");
    expect(farcaster).toContain("ensureInjectedWallets(wallets)");
    expect(farcaster).toContain("wallets={fallbackWallets}");
    expect(topBar).toContain("refreshInjectedWallets()");
    expect(topBar).toContain("menu.emptyPrompt");
    expect(topBar).toContain("<MobileWalletLinks");
    expect(account).toContain("refreshInjectedWallets()");
    expect(account).toContain("<MobileWalletLinks");
  });
});
