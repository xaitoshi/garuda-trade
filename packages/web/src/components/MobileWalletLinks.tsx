import type { MobileWalletLinkSet } from "../lib/injectedWallets";

/** Same-tab links. A new tab would stop iOS from handing the universal link to the wallet app. */
export function MobileWalletLinks({ links }: { links: MobileWalletLinkSet }) {
  return (
    <>
      <p className="mute" style={{ fontSize: 13, maxWidth: 220 }} data-testid="mobile-wallet-hint">{links.hint}</p>
      <a className="wopt" href={links.phantom.href} data-testid="open-phantom">{links.phantom.label}</a>
      <a className="wopt" href={links.solflare.href} data-testid="open-solflare">{links.solflare.label}</a>
    </>
  );
}
