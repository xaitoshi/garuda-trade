import type { LaunchStatus } from "./types";

/** "Opens Fri 10 PM SGT" from the sale's open time, in Singapore time. */
export function opensLabel(ms: number): string {
  const s = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Singapore" }).format(new Date(ms));
  return `Opens ${s.replace(":00", "")} SGT`;
}

/**
 * Squire card pill and button for the launch sale state.
 * `testSlot` (set by GET /launch for the signed-in allowlisted wallet only) keeps the public pill and enables Pay.
 * Absent or false, the card matches the public state exactly.
 */
export function squireLaunch(sq: LaunchStatus["squire"]): { pill: string; btn: string; open: boolean } {
  if (sq.state === "open") return { pill: `${sq.left} of ${sq.cap} left`, btn: "Pay & start", open: true };
  const closed =
    sq.state === "sold_out"
      ? { pill: "Sold out", btn: "Sold out", open: false }
      : sq.state === "prelaunch"
        ? { pill: opensLabel(sq.opensAt), btn: opensLabel(sq.opensAt), open: false }
        : { pill: "Opening soon", btn: "Opening soon", open: false };
  if (sq.testSlot) return { pill: closed.pill, btn: "Test slot", open: true };
  return closed;
}
