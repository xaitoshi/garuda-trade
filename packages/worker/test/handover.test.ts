import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Gate, Jobs, step } from "../src/handover.js";

const gates: Gate[] = [];
const start = async (o?: ConstructorParameters<typeof Gate>[0]) => {
  const g = new Gate(o);
  gates.push(g);
  await g.listen(0, "127.0.0.1");
  return { g, url: `http://127.0.0.1:${(g.server.address() as AddressInfo).port}` };
};
afterEach(async () => { for (const g of gates.splice(0)) await g.drain(0); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const body = (req: import("node:http").IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (d) => (s += d)).on("end", () => ok(s)); });

describe("Gate", () => {
  it("holds early requests, body included, and answers them once open", async () => {
    const { g, url } = await start();
    let done = 0;
    const calls = ["a", "b"].map((x) => fetch(url, { method: "POST", body: x }).then(async (r) => (done++, r.text())));
    await wait(50);
    expect(done).toBe(0);
    expect(await (await fetch(`${url}/_gate`)).json()).toMatchObject({ state: "standby", held: 2 });
    g.open((req, res) => void body(req).then((b) => res.end(`ok ${b}`)));
    expect((await Promise.all(calls)).sort()).toEqual(["ok a", "ok b"]);
  });

  it("drains: the answer under way finishes, new connections are refused", async () => {
    const { g, url } = await start();
    let arrived!: () => void;
    const inside = new Promise<void>((ok) => (arrived = ok));
    g.open((_req, res) => { arrived(); setTimeout(() => res.end("late"), 300); });
    const slow = fetch(url).then((r) => r.text());
    await inside;
    const left = g.drain(1000);
    await wait(10);
    await expect(fetch(url)).rejects.toThrow();
    expect(await slow).toBe("late");
    expect(await left).toBe(0);
  });

  it("gives up on an answer that never comes, and tells how many", async () => {
    const { g, url } = await start();
    let arrived!: () => void;
    const inside = new Promise<void>((ok) => (arrived = ok));
    g.open(() => arrived());
    const r = fetch(url).catch(() => "cut");
    await inside;
    expect(await g.drain(50)).toBe(1);
    expect(await r).toBe("cut");
  });

  it("answers 503 to held requests when it is stopped before opening, and past its limit", async () => {
    const { g, url } = await start({ maxHeld: 1 });
    const first = fetch(url);
    await wait(20);
    expect((await fetch(url)).status).toBe(503);
    void g.drain(200);
    expect((await first).status).toBe(503);
  });

  it("skips a held request whose visitor left", async () => {
    const { g, url } = await start();
    const r = request(url);
    r.on("error", () => {});
    r.end();
    await wait(20);
    r.destroy();
    await wait(20);
    let n = 0;
    g.open((_q, res) => { n++; res.end(); });
    expect(n).toBe(0);
  });

  it("keeps its state page to this machine", async () => {
    const { g, url } = await start();
    g.open((_q, res) => { res.statusCode = 404; res.end(); });
    expect((await fetch(`${url}/_gate`, { headers: { "x-forwarded-for": "1.2.3.4" } })).status).toBe(404);
  });
});

describe("Jobs", () => {
  it("never overlaps a job, pauses for a while, and waits for the running one on stop", async () => {
    const jobs = new Jobs();
    let started = 0, ended = 0;
    jobs.every(5, "j", async () => { started++; await wait(30); ended++; });
    await wait(20);
    expect(started).toBe(1);
    jobs.pause(60);
    await wait(50);
    expect([started, ended]).toEqual([1, 1]);
    await wait(40);
    expect(started).toBeGreaterThan(1);
    await jobs.stop();
    expect(ended).toBe(started);
  });

  it("reports an error and goes on", async () => {
    const seen: string[] = [];
    const jobs = new Jobs((n) => seen.push(n));
    await jobs.run("bad", async () => { throw new Error("x"); });
    expect(seen).toEqual(["bad"]);
  });
});

it("step: a step that fails or hangs does not stop the shutdown", async () => {
  const log: string[] = [];
  await step("a", 20, () => { throw new Error("boom"); }, (m) => log.push(m));
  await step("b", 20, () => new Promise(() => {}), (m) => log.push(m));
  expect(log).toEqual(["shutdown a: boom", "shutdown b: took over 20 ms"]);
});
