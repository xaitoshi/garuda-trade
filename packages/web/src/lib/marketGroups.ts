/** The market picker's tabs. A market belongs to the first group whose test accepts its asset class. FX is the Phoenix FX perps (EURUSD, GBPUSD, USDJPY, USDKRW, USDCHF, USDCAD, AUDUSD). */
export const GROUPS: { id: string; label: string; test: (c: string) => boolean }[] = [
  { id: "crypto", label: "Crypto", test: (c) => c.endsWith("crypto") },
  { id: "stocks", label: "Stocks", test: (c) => c === "equity" || c.startsWith("index") },
  { id: "fx", label: "FX", test: (c) => c === "fx" },
  { id: "compute", label: "Compute", test: (c) => c === "compute" },
  { id: "pre_ipo", label: "Pre-IPO", test: (c) => c === "pre_ipo" },
  { id: "commodities", label: "Commodities", test: (c) => c.startsWith("commodity") },
];

export const groupIdFor = (assetClass: string | undefined): string => GROUPS.find((g) => g.test(assetClass ?? ""))?.id ?? "crypto";
