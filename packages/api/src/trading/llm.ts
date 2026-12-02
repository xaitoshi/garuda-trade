import { ServiceError } from "../service.js";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type LlmMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface LlmToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmCompletion {
  content: string | null;
  toolCalls: LlmToolCall[];
  usage: { promptTokens: number; completionTokens: number; costUsd: number };
}

export interface LlmClient {
  readonly model: string;
  complete(req: { messages: LlmMessage[]; tools: LlmToolDef[]; maxTokens: number }): Promise<LlmCompletion>;
}

export const DEFAULT_OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-haiku-4.5";

export interface ChatConfig {
  /** Chat is on only when a provider key is set. */
  enabled: boolean;
  baseUrl: string;
  model: string;
  /** USD per million tokens, used only when the provider does not report a cost. */
  priceInPerMtok: number;
  priceOutPerMtok: number;
  maxUsdPerOwnerDay: number;
  maxUsdPerDay: number;
  /** Chat messages per owner, per minute and per hour. */
  perMinute: number;
  perHour: number;
  /** The same cap per client IP, per minute. */
  perIpPerMinute: number;
  maxUserChars: number;
  maxToolRounds: number;
  maxOutputTokens: number;
  /** Prompt and output tokens one user message may use across its tool rounds. */
  maxTokensPerMessage: number;
  maxMessagesPerThread: number;
  threadTtlMs: number;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : d;
};

export function openRouterKey(env: NodeJS.ProcessEnv): string | undefined {
  const k = env.OPENROUTER_API_KEY?.trim();
  return k ? k : undefined;
}

export function chatConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ChatConfig {
  return {
    enabled: Boolean(openRouterKey(env)),
    baseUrl: (env.OPENROUTER_BASE_URL?.trim() || DEFAULT_OPENROUTER_BASE).replace(/\/$/, ""),
    model: env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL,
    priceInPerMtok: num(env.OPENROUTER_PRICE_IN_PER_MTOK, 1),
    priceOutPerMtok: num(env.OPENROUTER_PRICE_OUT_PER_MTOK, 5),
    maxUsdPerOwnerDay: num(env.SANDBOX_CHAT_MAX_USD_PER_ACCOUNT_DAY, 1),
    maxUsdPerDay: num(env.SANDBOX_CHAT_MAX_USD_PER_DAY, 20),
    perMinute: num(env.SANDBOX_CHAT_PER_MIN, 8),
    perHour: num(env.SANDBOX_CHAT_PER_HOUR, 40),
    perIpPerMinute: num(env.SANDBOX_CHAT_PER_IP_PER_MIN, 20),
    maxUserChars: 1000,
    maxToolRounds: 6,
    maxOutputTokens: 1200,
    maxTokensPerMessage: 40_000,
    maxMessagesPerThread: 40,
    threadTtlMs: 30 * 86_400_000,
  };
}

/**
 * OpenRouter speaks the OpenAI chat-completions dialect, tool calls included. The key is read once from the
 * environment, sent only as a request header, and never appears in an error, a log line or a response body.
 */
export class OpenRouterClient implements LlmClient {
  readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cfg: ChatConfig;
  private readonly referer: string;

  constructor(private readonly apiKey: string, cfg: ChatConfig, opts: { fetchImpl?: typeof fetch; referer?: string } = {}) {
    this.cfg = cfg;
    this.model = cfg.model;
    this.baseUrl = cfg.baseUrl;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.referer = opts.referer ?? "https://garuda.markets";
  }

  async complete(req: { messages: LlmMessage[]; tools: LlmToolDef[]; maxTokens: number }): Promise<LlmCompletion> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          "http-referer": this.referer,
          "x-title": "Garuda Sandbox",
        },
        body: JSON.stringify({
          model: this.model,
          messages: req.messages,
          tools: req.tools,
          tool_choice: "auto",
          max_tokens: req.maxTokens,
          temperature: 0.2,
          usage: { include: true },
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ServiceError(502, "assistant_unavailable", "The strategy assistant could not be reached. Try again in a minute, or use the form.");
    }
    if (!res.ok) {
      throw new ServiceError(502, "assistant_unavailable", "The strategy assistant is unavailable right now. Try again in a minute, or use the form.");
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ServiceError(502, "assistant_unavailable", "The strategy assistant sent an unreadable reply. Try again, or use the form.");
    }
    return parseCompletion(body, this.cfg);
  }
}

export function parseCompletion(body: unknown, cfg: Pick<ChatConfig, "priceInPerMtok" | "priceOutPerMtok">): LlmCompletion {
  const b = (body ?? {}) as { choices?: { message?: { content?: unknown; tool_calls?: unknown } }[]; usage?: Record<string, unknown> };
  const msg = b.choices?.[0]?.message;
  if (!msg) throw new ServiceError(502, "assistant_unavailable", "The strategy assistant sent an empty reply. Try again, or use the form.");
  const toolCalls: LlmToolCall[] = [];
  if (Array.isArray(msg.tool_calls)) {
    for (const raw of msg.tool_calls) {
      const c = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
      if (typeof c.id !== "string" || typeof c.function?.name !== "string") continue;
      const args = typeof c.function.arguments === "string" ? c.function.arguments : JSON.stringify(c.function.arguments ?? {});
      toolCalls.push({ id: c.id, type: "function", function: { name: c.function.name, arguments: args } });
    }
  }
  const promptTokens = Number(b.usage?.prompt_tokens) || 0;
  const completionTokens = Number(b.usage?.completion_tokens) || 0;
  const reported = Number(b.usage?.cost);
  const costUsd = Number.isFinite(reported) && reported >= 0 && b.usage?.cost !== undefined
    ? reported
    : (promptTokens * cfg.priceInPerMtok + completionTokens * cfg.priceOutPerMtok) / 1_000_000;
  return { content: typeof msg.content === "string" ? msg.content : null, toolCalls, usage: { promptTokens, completionTokens, costUsd } };
}
