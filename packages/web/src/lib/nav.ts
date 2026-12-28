/** The one map of the site. The top nav, the phone bar and the tabs under the header all read it, so a page has a single place. */
export interface Section {
  id: "challenges" | "accounts" | "trade" | "payouts" | "community" | "agents";
  label: string;
  /** Tabs inside the section. The first one is where the section opens. */
  pages: readonly (readonly [path: string, label: string])[];
}

export const SECTIONS: readonly Section[] = [
  { id: "challenges", label: "Challenges", pages: [["/challenges", "All challenges"], ["/challenges/rules", "Rules"], ["/challenges/markets", "Markets"], ["/challenges/faq", "FAQ"]] },
  { id: "accounts", label: "Accounts", pages: [["/barracks", "Accounts"]] },
  { id: "trade", label: "Trade", pages: [["/terminal", "Trade"]] },
  { id: "payouts", label: "Payouts", pages: [["/payouts", "My payouts"], ["/verify", "All payouts"], ["/stats", "Stats"]] },
  { id: "community", label: "Community", pages: [["/leaderboard", "Leaderboard"], ["/social", "Social"], ["/calledit", "Called It"]] },
  { id: "agents", label: "AI agents", pages: [["/sandbox", "My agents"], ["/competition", "Competition"], ["/sandbox/docs", "API docs"]] },
];

const clean = (path: string) => path.replace(/\/+$/, "") || "/";

/** The tab a path belongs to: the longest match, so /challenges/rules is Rules and /social/p/1 is Social. */
export function pageOf(pathname: string): { section: Section; path: string } | undefined {
  const at = clean(pathname);
  let best: { section: Section; path: string } | undefined;
  for (const section of SECTIONS) {
    for (const [path] of section.pages) {
      if ((at === path || at.startsWith(`${path}/`)) && path.length > (best?.path.length ?? 0)) best = { section, path };
    }
  }
  return best;
}
