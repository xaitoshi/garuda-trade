import type { LlmClient, LlmCompletion, LlmMessage } from "./llm.js";
import type { ParsedSpec } from "./chat.js";
import { parseStrategyPrompt } from "./strategy-parse.js";

/** Local stand-in for OpenRouter. Used by `pnpm web:stub` so Backtest chat works without a provider key. */
export class HeuristicChatLlm implements LlmClient {
  readonly model = "garuda/heuristic";

  async complete(req: { messages: LlmMessage[]; tools: unknown; maxTokens: number }): Promise<LlmCompletion> {
    const last = req.messages.at(-1);
    if (last?.role === "tool") {
      let summary = "Backtest finished.";
      try {
        const body = JSON.parse(last.content) as { summary?: string; error?: string; message?: string; stats?: { pnl?: number; winRate?: number | null } };
        if (body.error) summary = body.message ?? "That run failed. Try a simpler strategy, or use the form.";
        else if (body.summary) {
          const wr = body.stats?.winRate;
          summary = `${body.summary}${wr == null ? "" : ` Win rate ${(wr * 100).toFixed(1)}%.`} Results approximate Phoenix fills from candles.`;
        }
      } catch {
        summary = "Backtest finished. Results approximate Phoenix fills from candles.";
      }
      return { content: summary, toolCalls: [], usage: { promptTokens: 40, completionTokens: 40, costUsd: 0 } };
    }

    const user = [...req.messages].reverse().find((m) => m.role === "user");
    const text = user && "content" in user ? String(user.content) : "";
    const current = specFromSystem(req.messages);
    const parsed = parseStrategyPrompt(text, current);
    return {
      content: null,
      toolCalls: [{ id: "heuristic_1", type: "function", function: { name: "run_backtest", arguments: JSON.stringify(parsed.args) } }],
      usage: { promptTokens: 80, completionTokens: 20, costUsd: 0 },
    };
  }
}

function specFromSystem(messages: LlmMessage[]): ParsedSpec | null {
  const sys = messages.find((m) => m.role === "system");
  if (!sys || !("content" in sys) || !sys.content) return null;
  const marker = "Current strategy, as last run: ";
  const i = sys.content.indexOf(marker);
  if (i < 0) return null;
  try {
    return JSON.parse(sys.content.slice(i + marker.length).split("\n")[0] ?? "") as ParsedSpec;
  } catch {
    return null;
  }
}
