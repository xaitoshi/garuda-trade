import type { SaleConfig } from "@garuda/api";
import { log } from "@garuda/log";
export { MainnetUsdcReceiver, assertMainnetCluster, mainnetCheckoutConfig } from "@garuda/chain";

/** A malformed SQUIRE_SALE_* value must not take the API down: report it and fall back to the defaults (enforced cap 101, display 100, Fri 22:00 SGT). */
export function saleConfigSafe(env: Record<string, string | undefined>, parse: (env: Record<string, string | undefined>) => SaleConfig): SaleConfig {
  try {
    return parse(env);
  } catch (e) {
    log.error(`[garuda-checkout] ${e instanceof Error ? e.message : e}; using the default Squire sale settings`);
    return parse({ ...env, SQUIRE_SALE_CAP: "", SQUIRE_DISPLAY_CAP: "", SQUIRE_SALE_OPENS_AT: "" });
  }
}
