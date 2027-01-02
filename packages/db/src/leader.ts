import pg from "pg";

/** One number per job: whoever holds this Postgres advisory lock is the only server allowed to work on the accounts. */
export const LEADER_KEY = 4_201_500;

export interface Leadership {
  /** Give the lock up (the next server takes it at once). Safe to call twice. */
  release(): Promise<void>;
}

/** The two calls made on a dedicated connection; replaced in tests. */
export interface LockSession {
  tryLock(): Promise<boolean>;
  close(): Promise<void>;
  /** Called once when the connection is gone without `close()`. */
  onGone(fn: () => void): void;
}

export async function pgLockSession(url: string, key = LEADER_KEY): Promise<LockSession> {
  const c = new pg.Client({ connectionString: url, keepAlive: true });
  let gone: (() => void) | undefined, closed = false;
  const lost = () => {
    if (closed) return;
    closed = true;
    gone?.();
  };
  c.on("error", lost);
  c.on("end", lost);
  await c.connect();
  return {
    tryLock: async () => (await c.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [key])).rows[0]!.ok,
    close: async () => {
      closed = true;
      await c.end().catch(() => undefined);
    },
    onGone: (fn) => (gone = fn),
  };
}

/**
 * Wait until this process is the only leader. The accounts live in the leader's memory, so two leaders would overwrite
 * each other. The lock belongs to one database connection: a server that dies lets it go by itself.
 *
 * If that connection drops (a database restart), the lock is taken again in the background. When another server got it
 * first, or it cannot be had back in `regainMs`, `onLost` is called and this process must stop working.
 */
export async function waitForLeadership(o: {
  open: () => Promise<LockSession>;
  onLost: (reason: string) => void;
  signal?: AbortSignal;
  pollMs?: number;
  regainMs?: number;
  log?: (m: string) => void;
}): Promise<Leadership> {
  const pollMs = o.pollMs ?? 50, log = o.log ?? (() => {});
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  let session: LockSession | undefined, released = false;

  const hold = (s: LockSession) => {
    session = s;
    s.onGone(() => void regain());
  };
  const regain = async () => {
    if (released) return;
    log("lock connection lost, taking the lock again");
    const until = Date.now() + (o.regainMs ?? 30_000);
    while (!released && Date.now() < until) {
      try {
        const s = await o.open();
        if (released) return void (await s.close());
        if (await s.tryLock()) return hold(s);
        await s.close();
        return o.onLost("another server took over");
      } catch {
        await sleep(Math.max(pollMs, 250));
      }
    }
    if (!released) o.onLost("the lock could not be taken again");
  };

  let s: LockSession | undefined;
  for (;;) {
    if (o.signal?.aborted) {
      await s?.close();
      throw new Error("stopped while waiting to take over");
    }
    try {
      if (!s) {
        s = await o.open();
        s.onGone(() => (s = undefined));
      }
      const won = await s.tryLock();
      if (won && s) break; // (the connection may drop right after)
    } catch (e) {
      log(`waiting for the lock: ${e instanceof Error ? e.message : e}`);
      await s?.close();
      s = undefined;
      await sleep(500);
    }
    await sleep(pollMs);
  }
  hold(s!);
  return {
    release: async () => {
      if (released) return;
      released = true;
      await session?.close();
    },
  };
}
