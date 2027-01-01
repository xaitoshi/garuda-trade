/* world: fusion. Every picture on the site is made of the same dots, and they fly from one picture to the next. */
import type { World } from "../world";
import css from "./fusion.css?inline";
import { Backdrop, MobileNav, Top } from "./Chrome";
import { Landing } from "./Landing";
import { ChallengesIntro, Tiers } from "./Challenges";
import { Accounts } from "./Accounts";
import { Leaderboard, Payouts } from "./Boards";
import { Fighter } from "./Fighter";

const world: World = { Landing, Top, MobileNav, Backdrop, ChallengesIntro, Tiers, Accounts, Payouts, Leaderboard, Fighter, led: true };
export { world, css };
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
