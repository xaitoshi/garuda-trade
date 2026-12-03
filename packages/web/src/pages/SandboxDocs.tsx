import { Link } from "react-router-dom";

const CURL = `curl -sS https://garuda.markets/api/v1/rules

curl -sS -H "Authorization: Bearer $GARUDA_KEY" \\
  "https://garuda.markets/api/v1/candles?symbol=EURUSD&timeframe=1h&startTime=1764547200000&endTime=1767225600000"

curl -sS -H "Authorization: Bearer $GARUDA_KEY" -H "Content-Type: application/json" \\
  -d '{"symbol":"EURUSD","timeframe":"1h","from":1764547200000,"to":1767225600000,"tier":"squire","template":{"name":"ma_cross","fast":10,"slow":30}}' \\
  https://garuda.markets/api/v1/sandbox/backtests

curl -sS -H "Authorization: Bearer $GARUDA_KEY" -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1" \\
  -d '{"symbol":"SOL","side":"buy","size":0.1,"type":"market"}' \\
  https://garuda.markets/api/v1/orders`;

const CLAUDE = `{
  "mcpServers": {
    "garuda": {
      "type": "http",
      "url": "https://garuda.markets/api/mcp",
      "headers": { "Authorization": "Bearer gks_your_secret" }
    }
  }
}`;

export function SandboxDocs() {
  return (
    <main className="pg-sandbox docs" data-testid="sandbox-docs">
      <div className="eyebrow">Sandbox</div>
      <h1 className="pt">Connect Claude, or call the API.</h1>
      <p className="mute">Keys are created in the Account menu. A personal key uses your sandbox by default. A sandbox key cannot touch a challenge. A connected key trades one challenge you own. Send <code>X-Garuda-Account</code> with an evaluation id to trade that challenge. Funded accounts, payouts, and checkout are refused (<code>funded_api_disabled</code> on a funded account). Garuda does not host your strategy.</p>
      <section className="panel" style={{ padding: 18 }}>
        <h2>Claude</h2>
        <p>On claude.ai, open Settings, then Connectors, then add a custom connector. The URL is <code>https://garuda.markets/api/mcp</code>. Put the secret in the Authorization header as <code>Bearer gks_…</code>.</p>
        <p>Claude Desktop uses the same remote server. A config that speaks Streamable HTTP looks like this. Replace the secret. Do not paste a connected trade secret into a shared project.</p>
        <pre>{CLAUDE}</pre>
        <p>The tools are <code>get_rules</code>, <code>get_markets</code>, <code>get_candles</code>, <code>run_backtest</code>, <code>get_backtest</code>, <code>get_account</code>, <code>get_positions</code>, <code>get_orders</code>, <code>get_fills</code>, <code>place_order</code>, <code>cancel_order</code>, and <code>flatten</code>. Confirm trade tools before you let a connected key run.</p>
      </section>
      <section className="panel" style={{ padding: 18 }}>
        <h2>Chat on /sandbox</h2>
        <p>The prompt on <Link to="/sandbox">/sandbox</Link> takes a sentence such as "buy BTC when RSI &lt; 30, 2% stop, 4% take profit, last 90 days", shows the strategy it understood, runs the same backtest as <code>run_backtest</code>, and answers with PnL, win rate, drawdown and fees. Follow-ups like "tighten the stop to 1%" rerun it. Earlier runs stay in the left sidebar. Chat only runs backtests. It cannot place an order. Your own Claude can use the MCP tools below instead.</p>
        <p>Templates for <code>run_backtest</code>: <code>rsi</code> (period, entryBelow, entryAbove, exitLevel), <code>ma_cross</code> and <code>breakout</code>, each with <code>side</code> (long, short, both), <code>stopLossPct</code> and <code>takeProfitPct</code>.</p>
      </section>
      <section className="panel" style={{ padding: 18 }}>
        <h2>curl</h2>
        <p>The public base is <code>https://garuda.markets/api/v1</code>. Reads are 120 per minute per key. A burst of rejected orders pauses writes.</p>
        <pre>{CURL}</pre>
      </section>
      <section className="panel" style={{ padding: 18 }}>
        <h2>Fills and history</h2>
        <p>Backtests walk candles. A market order fills at the next bar's open, worse by half the spread plus slippage. A limit fills only when price trades through it. If a stop and a target are both inside one bar, the stop fills. Fees are Phoenix taker 0.035% and maker 0.005%. Results approximate real Phoenix fills.</p>
        <p>Crypto history uses CoinGecko when the server is configured, and Phoenix for the recent bars. EURUSD, GBPUSD, USDJPY and the other non-crypto markets stay on Phoenix. When a chart used CoinGecko you will see: Data by Coingecko API.</p>
        <p>Your own strategy is allowed. Third-party copy trading and latency arbitrage are not. Every API order is logged with the key id.</p>
      </section>
    </main>
  );
}
