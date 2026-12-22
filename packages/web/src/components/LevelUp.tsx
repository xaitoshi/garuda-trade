import { useEffect, useState } from "react";
import type { ChallengeState, LevelUpRecord } from "../lib/types";
import { unseenCeremony, type Ceremony } from "../lib/ceremony";
import { CeremonyOverlay } from "./Ceremony";
import { api } from "../lib/api";

const seenKey = (id: string) => `garuda.levelup.seen.${id}`;
/** Only celebrate level ups that are recent; an old history entry seen on a new device stays quiet. */
const FRESH_MS = 3 * 24 * 3_600_000;

/** Which level up to celebrate: the newest one this browser has not shown yet. */
export function pendingCelebration(c: Pick<ChallengeState, "id" | "scaling">, seen: number, now = Date.now()): LevelUpRecord | undefined {
  const h = c.scaling?.history ?? [];
  const last = h[h.length - 1];
  if (!last || h.length <= seen || now - last.ts > FRESH_MS) return undefined;
  return last;
}

function ceremonyFromLevelUp(c: ChallengeState, rec: LevelUpRecord, count: number): Ceremony {
  return {
    id: `level_up:${count}`,
    kind: "level_up",
    ts: rec.ts,
    fromTier: rec.fromTier,
    fromLevel: rec.fromLevel,
    fromSize: rec.fromSize,
    toTier: rec.toTier,
    toLevel: rec.toLevel,
    toSize: rec.toSize,
  };
}

/** Funded and level-up celebration on the terminal. Eval unlock never opens this overlay. */
export function LevelUpCelebration({ c }: { c: ChallengeState }) {
  const fresh = unseenCeremony(c.ceremonies as Ceremony[] | undefined);
  const [rec, setRec] = useState<LevelUpRecord | undefined>();
  const [dismissed, setDismissed] = useState<string | undefined>();
  const count = c.scaling?.history.length ?? 0;
  useEffect(() => {
    let seen = 0;
    try {
      seen = Number(localStorage.getItem(seenKey(c.id)) ?? 0) || 0;
    } catch {
      /* storage blocked: still celebrate once per load */
    }
    setRec(pendingCelebration(c, seen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id, count]);
  if (fresh && fresh.id !== dismissed) {
    return (
      <CeremonyOverlay
        ceremony={fresh}
        onClose={() => {
          setDismissed(fresh.id);
          void api.markCeremony(c.id, fresh.id).catch(() => undefined);
        }}
      />
    );
  }
  if (!rec) return null;
  const close = () => {
    try {
      localStorage.setItem(seenKey(c.id), String(count));
    } catch {
      /* ignore */
    }
    setRec(undefined);
  };
  return <CeremonyOverlay ceremony={ceremonyFromLevelUp(c, rec, count)} onClose={close} />;
}
