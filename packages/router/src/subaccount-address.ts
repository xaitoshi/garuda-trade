import { getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";

/**
 * Phoenix isolated trader account for (authority, portfolio 0, subaccount index).
 * Public on-chain address. Callers may return it from the admin API. Do not log it.
 */
export async function phoenixSubaccountAddress(authority: string, subaccountIndex: number, traderPdaIndex = 0): Promise<string> {
  const pda = await getPhoenixTraderSubaccountAddress({
    authority: authority as never,
    traderPdaIndex,
    subaccountIndex,
  });
  return String(pda);
}
