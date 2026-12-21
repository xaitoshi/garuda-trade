import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RecordedMarket } from "./replay.js";

export const RECORDED_FIXTURE_PATH = fileURLToPath(new URL("../fixtures/phoenix-books.json", import.meta.url));
export const RECORDED_COMPUTE_FIXTURE_PATH = fileURLToPath(new URL("../fixtures/polymarket-compute-books.json", import.meta.url));

function readRecorded(path: string): RecordedMarket[] {
  return JSON.parse(readFileSync(path, "utf8")) as RecordedMarket[];
}

/** Recorded real Phoenix books (see `pnpm fixtures:record`). */
export function loadRecordedPhoenixMarkets(path: string = RECORDED_FIXTURE_PATH): RecordedMarket[] {
  return readRecorded(path);
}

/** Recorded real Polymarket GPU compute books. */
export function loadRecordedComputeMarkets(path: string = RECORDED_COMPUTE_FIXTURE_PATH): RecordedMarket[] {
  return readRecorded(path);
}

/**
 * Offline books for tests and the web stub: Phoenix recordings plus the four compute markets.
 * Passing an explicit path reads only that file.
 */
export function loadRecordedMarkets(path?: string): RecordedMarket[] {
  if (path) return readRecorded(path);
  return [...loadRecordedPhoenixMarkets(), ...loadRecordedComputeMarkets()];
}
