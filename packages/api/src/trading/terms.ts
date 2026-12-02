/** Shown on /verify and the rules page. Not a change to pass thresholds or payout math. */
export const API_TRADING_TERMS =
  "Your own strategy is allowed, including a bot or your own Claude project. Third-party copy trading and latency arbitrage are not. Orders placed with an API key are ordinary account orders and are logged with the key id for review. The API cannot move funds, request a payout, or trade a funded account.";

export const FILL_CAVEAT =
  "Results approximate real Phoenix fills. The backtest walks candles, not the historical order book. Spread and slippage are a published model, a limit fills only when price trades through it, and if a stop and a target are both inside one bar the stop fills first.";

/** Exact line required wherever CoinGecko bars are shown. */
export const COINGECKO_ATTRIBUTION = "Data by Coingecko API";
