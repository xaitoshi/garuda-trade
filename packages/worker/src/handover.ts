import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * The server's front door. It listens before the server is allowed to work: requests that come early wait here and are
 * answered as soon as `open` is called, so a visitor sees a slow answer during an update, never an error.
 */
export class Gate {
  readonly server: Server;
  private handler?: Handler;
  private held: [IncomingMessage, ServerResponse][] = [];
  private active = new Set<ServerResponse>();
  private state: "standby" | "active" | "draining" = "standby";

  constructor(private readonly o: { maxHeld?: number; info?: () => Record<string, unknown> } = {}) {
    this.server = createServer((req, res) => this.take(req, res));
    this.server.keepAliveTimeout = 72_000;
  }

  listen(port: number, host: string): Promise<void> {
    return new Promise((ok, fail) => {
      this.server.once("error", fail);
      this.server.listen(port, host, () => {
        this.server.off("error", fail);
        ok();
      });
    });
  }

  private take(req: IncomingMessage, res: ServerResponse): void {
    // For the deploy script on this machine only: requests that came through nginx carry X-Forwarded-For.
    if (req.url === "/_gate" && !req.headers["x-forwarded-for"]) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ state: this.state, held: this.held.length, active: this.active.size, ...this.o.info?.() }));
      return;
    }
    if (this.state === "draining") res.setHeader("connection", "close");
    this.active.add(res);
    res.once("close", () => this.active.delete(res));
    if (this.handler) return this.handler(req, res);
    if (this.held.length >= (this.o.maxHeld ?? 2000)) return this.refuse(res);
    this.held.push([req, res]);
  }

  private refuse(res: ServerResponse): void {
    if (res.destroyed || res.headersSent) return;
    res.writeHead(503, { "content-type": "application/json", "retry-after": "2" });
    res.end(JSON.stringify({ error: "restarting", message: "Garuda is restarting. Please try again." }));
  }

  /** Start answering: first everything that waited, in order. */
  open(handler: Handler): void {
    this.handler = handler;
    this.state = "active";
    const waiting = this.held;
    this.held = [];
    for (const [req, res] of waiting) if (!res.destroyed) handler(req, res);
  }

  /** Take no new connections and wait for the answers under way. Returns how many were still open at the time limit. */
  async drain(timeoutMs: number): Promise<number> {
    this.state = "draining";
    this.server.close();
    this.server.closeIdleConnections();
    for (const [, res] of this.held) this.refuse(res);
    this.held = [];
    for (const res of this.active) if (!res.headersSent) res.setHeader("connection", "close");
    const until = Date.now() + timeoutMs;
    while (this.active.size && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    const left = this.active.size;
    this.server.closeAllConnections();
    return left;
  }
}

/** Repeating background work that can be paused before a handover and waited for. One job never overlaps itself. */
export class Jobs {
  private timers: ReturnType<typeof setInterval>[] = [];
  private running = new Set<Promise<unknown>>();
  private pausedUntil = 0;
  constructor(private readonly onError: (name: string, e: unknown) => void = () => {}) {}

  run(name: string, fn: () => Promise<unknown>): Promise<unknown> {
    const p = (async () => fn())().catch((e) => this.onError(name, e));
    this.running.add(p);
    void p.finally(() => this.running.delete(p));
    return p;
  }

  every(ms: number, name: string, fn: () => Promise<unknown>): void {
    let busy = false;
    const t = setInterval(() => {
      if (busy || Date.now() < this.pausedUntil) return;
      busy = true;
      void this.run(name, fn).finally(() => (busy = false));
    }, ms);
    t.unref?.();
    this.timers.push(t);
  }

  /** Start nothing new for a while. It ends by itself, so an update that was called off leaves the server whole. */
  pause(ms: number): void {
    this.pausedUntil = Date.now() + ms;
  }

  get busy(): number {
    return this.running.size;
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    while (this.running.size) await Promise.allSettled([...this.running]);
  }
}

/** Run one shutdown step: an error or a step that hangs never stops the ones after it. */
export async function step(name: string, timeoutMs: number, fn: () => unknown, log: (m: string) => void): Promise<void> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const t0 = Date.now();
  try {
    await Promise.race([(async () => fn())(), new Promise((_, no) => (t = setTimeout(() => no(new Error(`took over ${timeoutMs} ms`)), timeoutMs)))]);
  } catch (e) {
    log(`shutdown ${name}: ${e instanceof Error ? e.message : e}`);
  } finally {
    clearTimeout(t);
    if (Date.now() - t0 > 500) log(`shutdown ${name}: ${Date.now() - t0} ms`);
  }
}
