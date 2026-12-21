import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ServiceError } from "../service.js";
import type { JournalService } from "./service.js";

const id = z.string().min(1).max(96);
const tag = z.string().trim().min(1).max(24);

const listQuery = z.object({
  challengeId: id.optional(),
  symbol: z.string().trim().min(1).max(24).optional(),
  tag: tag.optional(),
  flag: z.string().trim().min(1).max(40).optional(),
  result: z.enum(["win", "loss"]).optional(),
});

const putBody = z
  .object({
    challengeId: id,
    thesis: z.string().max(560).nullable().optional(),
    setup_tags: z.array(z.string()).max(16).optional(),
    mistake_tags: z.array(z.string()).max(16).optional(),
    note: z.string().max(4000).nullable().optional(),
  })
  .strict();

const pendingBody = z
  .object({
    challengeId: id,
    symbol: z.string().trim().min(1).max(24),
    thesis: z.string().max(560).nullable(),
  })
  .strict();

export function registerJournalRoutes(
  app: FastifyInstance,
  opts: {
    journal: JournalService;
    viewer: (req: FastifyRequest) => Promise<string | undefined>;
  },
) {
  const signedIn = async (req: FastifyRequest): Promise<string> => {
    const w = await opts.viewer(req);
    if (!w) throw new ServiceError(401, "unauthorized", "Sign in to use the trade journal");
    return w;
  };

  app.get("/journal", async (req) => {
    const wallet = await signedIn(req);
    const q = listQuery.parse(req.query ?? {});
    return opts.journal.list(wallet, q);
  });

  app.put("/journal/pending-thesis", async (req) => {
    const wallet = await signedIn(req);
    const body = pendingBody.parse(req.body ?? {});
    return opts.journal.putPending(wallet, body.challengeId, body.symbol, body.thesis);
  });

  app.put<{ Params: { tradeRef: string } }>("/journal/:tradeRef", async (req) => {
    const wallet = await signedIn(req);
    const tradeRef = id.parse(req.params.tradeRef);
    if (tradeRef === "pending-thesis") throw new ServiceError(404, "not_found", "Not found");
    const body = putBody.parse(req.body ?? {});
    return opts.journal.upsert(wallet, tradeRef, {
      challengeId: body.challengeId,
      thesis: body.thesis,
      setupTags: body.setup_tags,
      mistakeTags: body.mistake_tags,
      note: body.note,
    });
  });
}
