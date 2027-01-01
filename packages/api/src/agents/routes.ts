import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthService } from "../auth.js";
import { ServiceError } from "../service.js";
import type { AgentService } from "./service.js";

const createBody = z.object({
  name: z.string().min(1).max(40),
  accountKind: z.enum(["sandbox", "pixel_knight"]),
  accountId: z.string().min(1).max(64).optional(),
  avatar: z.enum(["pixel", "1", "2", "3", "4"]).optional(),
  strategyNote: z.string().max(500).optional(),
}).strict();

const patchBody = z.object({
  name: z.string().min(1).max(40).optional(),
  avatar: z.enum(["pixel", "1", "2", "3", "4"]).optional(),
  strategyNote: z.string().max(500).nullable().optional(),
}).strict();

const enrollBody = z.object({ agentId: z.string().min(1).max(64) }).strict();

export function registerAgentRoutes(app: FastifyInstance, opts: { agents: AgentService; auth?: AuthService }): void {
  const agents = opts.agents;

  const originOf = (req: FastifyRequest) => {
    const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() || "http";
    const host = (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0]?.trim() || req.headers.host || "localhost";
    return `${proto}://${host}`;
  };

  const walletOf = async (req: FastifyRequest): Promise<string> => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    if (opts.auth) {
      if (!token || token.startsWith("gks_")) throw new ServiceError(401, "unauthorized", "Sign in to manage agents");
      const session = await opts.auth.authenticate(token);
      if (!session) throw new ServiceError(401, "unauthorized", "Sign in to manage agents");
      return session.wallet;
    }
    const q = (req.query as { wallet?: string } | undefined)?.wallet;
    const bodyWallet = req.body && typeof req.body === "object" && "wallet" in req.body ? String((req.body as { wallet?: string }).wallet ?? "") : "";
    const wallet = q || bodyWallet;
    if (!wallet) throw new ServiceError(401, "unauthorized", "Sign in to manage agents");
    return wallet;
  };

  const sendLlms = async (_req: FastifyRequest, reply: { type: (t: string) => { send: (b: string) => unknown } }) => {
    return reply.type("text/plain; charset=utf-8").send(agents.llmsTxt());
  };
  app.get("/llms.txt", sendLlms);
  app.get("/api/llms.txt", sendLlms);

  app.get("/competition", async () => agents.overview());
  app.get("/api/competition", async () => agents.overview());
  app.get("/competition/leaderboard", async () => agents.leaderboard());
  app.get("/api/competition/leaderboard", async () => agents.leaderboard());

  const enroll = async (req: FastifyRequest) => {
    const wallet = await walletOf(req);
    const body = enrollBody.parse(req.body);
    return agents.enroll(wallet, body.agentId);
  };
  const withdraw = async (req: FastifyRequest) => {
    const wallet = await walletOf(req);
    const body = enrollBody.parse(req.body);
    return agents.withdraw(wallet, body.agentId);
  };
  app.post("/competition/enroll", enroll);
  app.post("/api/competition/enroll", enroll);
  app.post("/competition/withdraw", withdraw);
  app.post("/api/competition/withdraw", withdraw);

  for (const prefix of ["/v1", "/api/v1"]) {
    app.get(`${prefix}/agents`, async (req) => agents.list(await walletOf(req)));
    app.post(`${prefix}/agents`, async (req, reply) => {
      const wallet = await walletOf(req);
      const body = createBody.parse(req.body);
      const made = await agents.create(wallet, body, originOf(req));
      return reply.status(201).send(made);
    });
    app.get<{ Params: { id: string } }>(`${prefix}/agents/:id`, async (req) => agents.get(await walletOf(req), req.params.id));
    app.patch<{ Params: { id: string } }>(`${prefix}/agents/:id`, async (req) => {
      const body = patchBody.parse(req.body ?? {});
      return agents.patch(await walletOf(req), req.params.id, body);
    });
    app.post<{ Params: { id: string } }>(`${prefix}/agents/:id/keys`, async (req) => agents.rotateKey(await walletOf(req), req.params.id, originOf(req)));
    app.delete<{ Params: { id: string } }>(`${prefix}/agents/:id`, async (req) => agents.remove(await walletOf(req), req.params.id));
  }
}
