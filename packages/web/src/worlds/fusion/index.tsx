/* world: fusion. Every picture on the site is made of the same dots, and they fly from one picture to the next. */
import { lazy } from "react";
import type { World } from "../world";
import css from "./fusion.css?inline";
import { Backdrop, MobileNav, Top } from "./Chrome";
import { Landing } from "./Landing";
import { Fighter } from "./Fighter";

// Pages are fetched when they are opened; App.tsx gets the main ones ready in advance.
const ChallengesIntro = lazy(async () => ({ default: (await import("./Challenges")).ChallengesIntro }));
const Tiers = lazy(async () => ({ default: (await import("./Challenges")).Tiers }));
const Accounts = lazy(async () => ({ default: (await import("./Accounts")).Accounts }));
const Payouts = lazy(async () => ({ default: (await import("./Boards")).Payouts }));
const Leaderboard = lazy(async () => ({ default: (await import("./Boards")).Leaderboard }));

const world: World = { Landing, Top, MobileNav, Backdrop, ChallengesIntro, Tiers, Accounts, Payouts, Leaderboard, Fighter, led: true };
export { world, css };
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
