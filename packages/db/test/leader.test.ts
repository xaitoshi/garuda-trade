import { describe, expect, it } from "vitest";
import { waitForLeadership, type LockSession } from "../src/index.js";

/** One lock, as Postgres keeps it: owned by a connection, free again when that connection is gone. */
function lockServer() {
  const s = { owner: undefined as object | undefined, sessions: [] as { drop: () => void }[], down: false };
  const open = async (): Promise<LockSession> => {
    if (s.down) throw new Error("connection refused");
    const me = {};
    let gone = () => {};
    const free = () => { if (s.owner === me) s.owner = undefined; };
    s.sessions.push({ drop: () => { free(); gone(); } });
    return {
      tryLock: async () => (s.owner && s.owner !== me ? false : ((s.owner = me), true)),
      close: async () => free(),
      onGone: (fn) => (gone = fn),
    };
  };
  return { s, open };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("waitForLeadership", () => {
  it("lets one server work at a time: the second waits for the first to let go", async () => {
    const { open } = lockServer();
    const lost: string[] = [];
    const a = await waitForLeadership({ open, onLost: (r) => lost.push(r), pollMs: 2 });
    let b = false;
    const second = waitForLeadership({ open, onLost: (r) => lost.push(r), pollMs: 2 }).then((l) => ((b = true), l));
    await wait(30);
    expect(b).toBe(false);
    await a.release();
    await a.release();
    await second;
    expect(b).toBe(true);
    expect(lost).toEqual([]);
  });

  it("takes the lock again after the database connection drops", async () => {
    const { s, open } = lockServer();
    const lost: string[] = [];
    await waitForLeadership({ open, onLost: (r) => lost.push(r), pollMs: 2 });
    s.sessions[0]!.drop();
    await wait(30);
    expect(s.owner).toBeDefined();
    expect(lost).toEqual([]);
  });

  it("stops working when another server got the lock meanwhile", async () => {
    const { s, open } = lockServer();
    const lost: string[] = [];
    await waitForLeadership({ open, onLost: (r) => lost.push(r), pollMs: 2 });
    const drop = s.sessions[0]!.drop;
    const other = {};
    const take = () => { s.owner = other; };
    drop();
    take();
    await wait(30);
    expect(lost).toEqual(["another server took over"]);
  });

  it("waits through a database that is down, and gives up when the process is stopped", async () => {
    const { s, open } = lockServer();
    s.down = true;
    const ac = new AbortController();
    const p = waitForLeadership({ open, onLost: () => {}, pollMs: 2, signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toThrow("stopped while waiting");
  });
});
