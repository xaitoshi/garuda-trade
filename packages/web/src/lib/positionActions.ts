/** Words for a reverse that closed the old side and then could not open the new one. */
export function reverseNotice(res: { accepted: boolean; closed: boolean; reversed: boolean; reason?: string; toSide?: "long" | "short"; symbol: string }): { ok: boolean; text: string } {
  if (res.accepted && res.reversed) {
    return { ok: true, text: `Reversed ${res.symbol} to ${res.toSide === "short" ? "short" : "long"}.` };
  }
  const reason = (res.reason ?? "rejected").replace(/[_:]/g, " ");
  if (res.closed && !res.reversed) return { ok: false, text: `Closed ${res.symbol}, but the reverse did not open: ${reason}.` };
  return { ok: false, text: `Could not reverse ${res.symbol}: ${reason}.` };
}

export function closeNotice(symbol: string, accepted: boolean, reason?: string): { ok: boolean; text: string } {
  if (accepted) return { ok: true, text: `Closed ${symbol}.` };
  return { ok: false, text: `Could not close ${symbol}: ${(reason ?? "rejected").replace(/[_:]/g, " ")}.` };
}
