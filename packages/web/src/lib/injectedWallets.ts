import {
  BaseMessageSignerWalletAdapter,
  isVersionedTransaction,
  WalletAccountError,
  WalletConnectionError,
  WalletDisconnectedError,
  WalletDisconnectionError,
  WalletError,
  WalletNotConnectedError,
  WalletNotReadyError,
  WalletPublicKeyError,
  WalletReadyState,
  WalletSendTransactionError,
  WalletSignMessageError,
  WalletSignTransactionError,
  type Adapter,
  type SendTransactionOptions,
  type SupportedTransactionVersions,
  type WalletName,
} from "@solana/wallet-adapter-base";
import {
  PublicKey,
  type Connection,
  type SendOptions,
  type Transaction,
  type TransactionSignature,
  type TransactionVersion,
  type VersionedTransaction,
} from "@solana/web3.js";

/**
 * Names match the Wallet Standard registration. useStandardWalletAdapters (wallet-adapter-react 0.15.40)
 * drops an explicit adapter when a Standard wallet has the same name, so Phantom and Solflare are not listed twice.
 */
export const PHANTOM_WALLET_NAME = "Phantom" as WalletName<"Phantom">;
export const SOLFLARE_WALLET_NAME = "Solflare" as WalletName<"Solflare">;

export const NO_SOLANA_WALLET_PROMPT = "No Solana wallet found. Install Phantom or Solflare, then reload.";
export const MOBILE_WALLET_HINT = "Open this page inside your wallet app to connect.";
export const OPEN_IN_PHANTOM = "Open in Phantom";
export const OPEN_IN_SOLFLARE = "Open in Solflare";

/** How often to re-check for an extension that injects just after the first paint, and how long that lasts. */
export const INJECTED_DETECT_INTERVAL_MS = 250;
export const INJECTED_DETECT_WINDOW_MS = 5_000;

const MOBILE_UA = /Android|iPhone|iPad|iPod/i;

interface InjectedProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: PublicKey | { toBytes(): Uint8Array } | string | null;
  isConnected?: boolean;
  connect(options?: { onlyIfTrusted?: boolean }): Promise<{ publicKey?: InjectedProvider["publicKey"] } | void>;
  disconnect(): Promise<void>;
  signTransaction?<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T>;
  signAllTransactions?<T extends Transaction | VersionedTransaction>(transactions: T[]): Promise<T[]>;
  signMessage?(message: Uint8Array): Promise<{ signature: Uint8Array } | Uint8Array>;
  signAndSendTransaction?(transaction: Transaction | VersionedTransaction, options?: SendOptions): Promise<{ signature: string } | string>;
  on?(event: string, handler: (payload?: unknown) => void): void;
  off?(event: string, handler: (payload?: unknown) => void): void;
  removeListener?(event: string, handler: (payload?: unknown) => void): void;
}

interface WalletWindow {
  phantom?: { solana?: InjectedProvider };
  solana?: InjectedProvider;
  solflare?: InjectedProvider;
  addEventListener?(type: string, listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: string, listener: () => void): void;
}

function browserWindow(): WalletWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as WalletWindow;
}

/** Phantom's own object, then the legacy `window.solana` object when it says it is Phantom. */
export function phantomProvider(scope: WalletWindow | null = browserWindow()): InjectedProvider | null {
  const dedicated = scope?.phantom?.solana;
  if (dedicated) return dedicated;
  const injected = scope?.solana;
  if (injected?.isPhantom === true) return injected;
  return null;
}

/** Solflare injects `window.solflare` and sets `isSolflare`. */
export function solflareProvider(scope: WalletWindow | null = browserWindow()): InjectedProvider | null {
  const injected = scope?.solflare;
  if (injected?.isSolflare === true) return injected;
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Wallet request failed";
}

function toPublicKey(value: unknown): PublicKey {
  if (value instanceof PublicKey) return value;
  if (typeof value === "string") return new PublicKey(value);
  if (value instanceof Uint8Array) return new PublicKey(value);
  if (value && typeof value === "object" && "toBytes" in value && typeof (value as { toBytes: unknown }).toBytes === "function") {
    return new PublicKey((value as { toBytes(): Uint8Array }).toBytes());
  }
  throw new WalletPublicKeyError("Wallet returned an unrecognized public key");
}

function signatureBytes(result: { signature: Uint8Array } | Uint8Array): Uint8Array {
  const bytes = result instanceof Uint8Array ? result : result.signature;
  if (!(bytes instanceof Uint8Array)) throw new WalletSignMessageError("Wallet returned no signature");
  return bytes;
}

function isVersioned(transaction: Transaction | VersionedTransaction): transaction is VersionedTransaction {
  return isVersionedTransaction(transaction);
}

function txSignature(result: { signature: string } | string): string {
  const signature = typeof result === "string" ? result : result?.signature;
  if (!signature) throw new WalletSendTransactionError("Wallet returned no signature");
  return signature;
}

function svgIcon(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const tracked = new Set<InjectedWalletAdapter>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollStarted = 0;
let loadTarget: WalletWindow | null = null;

function stopPoll(): void {
  if (pollTimer != null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function onWindowLoad(): void {
  loadTarget = null;
  for (const adapter of tracked) adapter.detect();
}

function armLateDetection(): void {
  const win = browserWindow();
  if (!win) return;
  const pending = [...tracked].some((adapter) => adapter.readyState !== WalletReadyState.Installed);
  if (pending && pollTimer == null) {
    pollStarted = Date.now();
    pollTimer = setInterval(() => {
      for (const adapter of tracked) adapter.detect();
      const stillWaiting = [...tracked].some((adapter) => adapter.readyState !== WalletReadyState.Installed);
      if (!stillWaiting || Date.now() - pollStarted >= INJECTED_DETECT_WINDOW_MS) stopPoll();
    }, INJECTED_DETECT_INTERVAL_MS);
    if (typeof pollTimer === "object" && pollTimer !== null && "unref" in pollTimer && typeof pollTimer.unref === "function") pollTimer.unref();
  }
  if (!loadTarget && typeof document !== "undefined" && document.readyState !== "complete" && win.addEventListener) {
    loadTarget = win;
    win.addEventListener("load", onWindowLoad, { once: true });
  }
}

/** Re-check Phantom and Solflare. The connect menu calls this so a late injection does not need a reload. */
export function refreshInjectedWallets(): void {
  for (const adapter of tracked) adapter.detect();
}

/** Drops adapters created in tests so a later case does not see them. */
export function resetInjectedWalletDetection(): void {
  stopPoll();
  if (loadTarget?.removeEventListener) loadTarget.removeEventListener("load", onWindowLoad);
  loadTarget = null;
  tracked.clear();
}

class InjectedWalletAdapter extends BaseMessageSignerWalletAdapter {
  readonly injectedFallback = true;
  readonly supportedTransactionVersions: SupportedTransactionVersions = new Set<TransactionVersion>(["legacy", 0]);
  private _readyState: WalletReadyState = WalletReadyState.NotDetected;
  private _publicKey: PublicKey | null = null;
  private _connecting = false;
  private _disconnecting = false;
  private _provider: InjectedProvider | null = null;

  constructor(
    readonly name: WalletName,
    readonly url: string,
    readonly icon: string,
    private readonly find: () => InjectedProvider | null,
  ) {
    super();
    tracked.add(this);
    this.detect();
    armLateDetection();
  }

  get publicKey(): PublicKey | null {
    return this._publicKey;
  }

  get connecting(): boolean {
    return this._connecting;
  }

  get readyState(): WalletReadyState {
    return this._readyState;
  }

  /** Moves NotDetected → Installed once the provider is on the page. Stays installed after that. */
  detect(): boolean {
    if (this._readyState === WalletReadyState.Installed) return true;
    let provider: InjectedProvider | null = null;
    try {
      provider = this.find();
    } catch {
      return false;
    }
    if (!provider) return false;
    this._readyState = WalletReadyState.Installed;
    this.emit("readyStateChange", this._readyState);
    return true;
  }

  override async autoConnect(): Promise<void> {
    const provider = this.find();
    if (!provider || this._readyState !== WalletReadyState.Installed || this.connected) return;
    try {
      if (!provider.publicKey) await provider.connect({ onlyIfTrusted: true });
    } catch {
      return;
    }
    try {
      await this.connect();
    } catch {
      /* A page load must not surface a rejected silent connect. */
    }
  }

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    try {
      this.detect();
      if (this._readyState !== WalletReadyState.Installed) throw new WalletNotReadyError();
      const provider = this.find();
      if (!provider) throw new WalletNotReadyError();
      this._connecting = true;

      let raw = provider.publicKey ?? null;
      if (!raw) {
        let result: { publicKey?: InjectedProvider["publicKey"] } | void;
        try {
          result = await provider.connect();
        } catch (error) {
          throw new WalletConnectionError(messageOf(error), error);
        }
        raw = provider.publicKey ?? result?.publicKey ?? null;
      }
      if (!raw) throw new WalletAccountError();

      const publicKey = toPublicKey(raw);
      this.bind(provider);
      this._provider = provider;
      this._publicKey = publicKey;
      this.emit("connect", publicKey);
    } catch (error) {
      const wrapped = error instanceof WalletError ? error : new WalletConnectionError(messageOf(error), error);
      this.emit("error", wrapped);
      throw wrapped;
    } finally {
      this._connecting = false;
    }
  }

  async disconnect(): Promise<void> {
    const provider = this._provider;
    this._disconnecting = true;
    try {
      if (provider) {
        this.unbind(provider);
        this._provider = null;
        this._publicKey = null;
        try {
          await provider.disconnect();
        } catch (error) {
          this.emit("error", new WalletDisconnectionError(messageOf(error), error));
        }
      } else {
        this._publicKey = null;
      }
      this.emit("disconnect");
    } finally {
      this._disconnecting = false;
    }
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
    try {
      const provider = this.connectedProvider();
      if (!provider.signTransaction) throw new WalletSignTransactionError("This wallet cannot sign transactions");
      return await provider.signTransaction(transaction);
    } catch (error) {
      const wrapped = error instanceof WalletError ? error : new WalletSignTransactionError(messageOf(error), error);
      this.emit("error", wrapped);
      throw wrapped;
    }
  }

  override async signAllTransactions<T extends Transaction | VersionedTransaction>(transactions: T[]): Promise<T[]> {
    try {
      const provider = this.connectedProvider();
      if (provider.signAllTransactions) return await provider.signAllTransactions(transactions);
      const signed: T[] = [];
      for (const transaction of transactions) signed.push(await this.signTransaction(transaction));
      return signed;
    } catch (error) {
      if (error instanceof WalletError) throw error;
      const wrapped = new WalletSignTransactionError(messageOf(error), error);
      this.emit("error", wrapped);
      throw wrapped;
    }
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    try {
      const provider = this.connectedProvider();
      if (!provider.signMessage) throw new WalletSignMessageError("This wallet cannot sign messages");
      return signatureBytes(await provider.signMessage(message));
    } catch (error) {
      const wrapped = error instanceof WalletError ? error : new WalletSignMessageError(messageOf(error), error);
      this.emit("error", wrapped);
      throw wrapped;
    }
  }

  override async sendTransaction(
    transaction: Transaction | VersionedTransaction,
    connection: Connection,
    options: SendTransactionOptions = {},
  ): Promise<TransactionSignature> {
    const provider = this._provider;
    if (!provider?.signAndSendTransaction || !this._publicKey) {
      // The base signature is polymorphic on `this` and rejects VersionedTransaction from an override. Runtime still accepts both.
      return super.sendTransaction(transaction as Transaction, connection, options);
    }
    try {
      const { signers, ...sendOptions } = options;
      let tx: Transaction | VersionedTransaction = transaction;
      if (isVersioned(tx)) {
        if (!this.supportedTransactionVersions?.has(tx.version)) {
          throw new WalletSendTransactionError(`Sending transaction version ${String(tx.version)} isn't supported by this wallet`);
        }
        if (signers?.length) tx.sign(signers);
      } else {
        const legacy = await this.prepareTransaction(tx, connection, sendOptions);
        if (signers?.length) legacy.partialSign(...signers);
        tx = legacy;
      }
      const result = await provider.signAndSendTransaction(tx, sendOptions);
      return txSignature(result);
    } catch (error) {
      const wrapped = error instanceof WalletError ? error : new WalletSendTransactionError(messageOf(error), error);
      this.emit("error", wrapped);
      throw wrapped;
    }
  }

  private connectedProvider(): InjectedProvider {
    if (!this._provider || !this._publicKey) throw new WalletNotConnectedError();
    return this._provider;
  }

  private bind(provider: InjectedProvider): void {
    provider.on?.("disconnect", this.onProviderDisconnect);
    provider.on?.("accountChanged", this.onAccountChanged);
  }

  private unbind(provider: InjectedProvider): void {
    if (provider.off) {
      provider.off("disconnect", this.onProviderDisconnect);
      provider.off("accountChanged", this.onAccountChanged);
      return;
    }
    provider.removeListener?.("disconnect", this.onProviderDisconnect);
    provider.removeListener?.("accountChanged", this.onAccountChanged);
  }

  private readonly onProviderDisconnect = (): void => {
    if (this._disconnecting) return;
    const provider = this._provider;
    if (!provider && !this._publicKey) return;
    if (provider) this.unbind(provider);
    this._provider = null;
    this._publicKey = null;
    this.emit("error", new WalletDisconnectedError());
    this.emit("disconnect");
  };

  private readonly onAccountChanged = (next: unknown): void => {
    if (!this._publicKey || this._disconnecting) return;
    if (next == null) {
      void this.disconnect();
      return;
    }
    try {
      const publicKey = toPublicKey(next);
      if (publicKey.equals(this._publicKey)) return;
      this._publicKey = publicKey;
      this.emit("connect", publicKey);
    } catch (error) {
      this.emit("error", new WalletPublicKeyError(messageOf(error), error));
    }
  };
}

export class PhantomInjectedAdapter extends InjectedWalletAdapter {
  constructor() {
    super(PHANTOM_WALLET_NAME, "https://phantom.app", svgIcon("#ab9ff2"), () => phantomProvider());
  }
}

export class SolflareInjectedAdapter extends InjectedWalletAdapter {
  constructor() {
    super(SOLFLARE_WALLET_NAME, "https://solflare.com", svgIcon("#fc822b"), () => solflareProvider());
  }
}

/** Adds Phantom and Solflare when the caller did not already pass an adapter with that name. */
export function ensureInjectedWallets(wallets: Adapter[]): Adapter[] {
  const names = new Set<string>(wallets.map((wallet) => wallet.name));
  if (names.has(PHANTOM_WALLET_NAME) && names.has(SOLFLARE_WALLET_NAME)) return wallets;
  const next = [...wallets];
  if (!names.has(PHANTOM_WALLET_NAME)) next.push(new PhantomInjectedAdapter());
  if (!names.has(SOLFLARE_WALLET_NAME)) next.push(new SolflareInjectedAdapter());
  return next;
}

type ListedWallet = {
  adapter: { name: string; standard?: boolean; injectedFallback?: boolean };
  readyState: WalletReadyState;
};

function adapterRank(adapter: ListedWallet["adapter"]): number {
  if (adapter.standard === true) return 2;
  const ctor = (adapter as { constructor?: { name?: string } }).constructor?.name;
  if (ctor === "StandardWalletAdapter") return 2;
  if (adapter.injectedFallback === true) return 0;
  return 1;
}

/** Installed and loadable wallets, one per name. Wallet Standard wins over the injected fallback. */
export function visibleWallets<T extends ListedWallet>(wallets: T[]): T[] {
  const byName = new Map<string, T>();
  for (const wallet of wallets) {
    if (wallet.readyState !== WalletReadyState.Installed && wallet.readyState !== WalletReadyState.Loadable) continue;
    const prev = byName.get(wallet.adapter.name);
    if (!prev || adapterRank(wallet.adapter) > adapterRank(prev.adapter)) byName.set(wallet.adapter.name, wallet);
  }
  return [...byName.values()];
}

export function isMobileWalletBrowser(userAgent: string): boolean {
  return MOBILE_UA.test(userAgent);
}

export function phantomBrowseUrl(pageUrl: string, origin: string): string {
  return `https://phantom.app/ul/browse/${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`;
}

export function solflareBrowseUrl(pageUrl: string, origin: string): string {
  return `https://solflare.com/ul/v1/browse/${encodeURIComponent(pageUrl)}?ref=${encodeURIComponent(origin)}`;
}

export interface MobileWalletLinkSet {
  hint: string;
  phantom: { label: string; href: string };
  solflare: { label: string; href: string };
}

export function currentUserAgent(): string {
  return typeof navigator === "undefined" ? "" : navigator.userAgent;
}

export function currentPageTarget(): { pageUrl: string; origin: string } {
  if (typeof location === "undefined") return { pageUrl: "", origin: "" };
  return { pageUrl: location.href, origin: location.origin };
}

export function connectMenuModel<T extends ListedWallet>(input: {
  wallets: T[];
  userAgent: string;
  pageUrl: string;
  origin: string;
}): { wallets: T[]; emptyPrompt: string | null; mobile: MobileWalletLinkSet | null } {
  const wallets = visibleWallets(input.wallets);
  if (wallets.length > 0) return { wallets, emptyPrompt: null, mobile: null };
  if (isMobileWalletBrowser(input.userAgent)) {
    return {
      wallets,
      emptyPrompt: null,
      mobile: {
        hint: MOBILE_WALLET_HINT,
        phantom: { label: OPEN_IN_PHANTOM, href: phantomBrowseUrl(input.pageUrl, input.origin) },
        solflare: { label: OPEN_IN_SOLFLARE, href: solflareBrowseUrl(input.pageUrl, input.origin) },
      },
    };
  }
  return { wallets, emptyPrompt: NO_SOLANA_WALLET_PROMPT, mobile: null };
}
