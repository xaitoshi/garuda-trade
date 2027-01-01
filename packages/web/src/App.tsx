import { warm } from "./lib/hooks";
import { api } from "./lib/api";
import { useSession } from "./lib/session";
import { Suspense, lazy, useMemo, type ReactNode, useEffect } from "react";
import { ReferralCapture } from "./lib/ref";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import type { Adapter } from "@solana/wallet-adapter-base";
import { SOLANA_RPC, DEV_WALLET } from "./lib/config";
import { DevWalletAdapter } from "./lib/devWallet";
import { ensureInjectedWallets } from "./lib/injectedWallets";
import { FARCASTER_WALLET_ENABLED, MINIAPP_TRADING, usesFarcasterWallet } from "./lib/farcasterFlag";
import { FarcasterWalletBoundary } from "./lib/farcasterWallet";
import { SessionProvider } from "./lib/session";
import { PrivyApp } from "./lib/PrivyApp";
import { TopBar } from "./components/TopBar";
import { MobileNav } from "./components/MobileNav";
import { useRevealAll } from "./lib/revealAll";
import { PageviewTracker } from "./components/PageviewTracker";
import { JourneyTracker } from "./components/JourneyTracker";
import { EmailPrompt } from "./components/EmailPrompt";
import { SignInDialog } from "./components/SignInDialog";
import { BackLink } from "./components/BackLink";
import { PageSkeleton } from "./components/Skeleton";
import { SectionNav } from "./components/SectionNav";
import { useWorld } from "./worlds/world";

/**
 * Every page is its own file, so a visitor downloads the page they open and not the whole site. The main ones are fetched
 * quietly once the first page is up (see READY), so moving between them never waits.
 */
const loadLanding = () => import("./pages/Landing");
const loadChallenges = () => import("./pages/Challenges");
const loadChallengeInfo = () => import("./pages/ChallengeInfo");
const loadTerminal = () => import("./pages/Terminal");
const loadBarracks = () => import("./pages/Barracks");
const loadRevive = () => import("./pages/Revive");
const loadLeaderboard = () => import("./pages/Leaderboard");
const loadVerify = () => import("./pages/Verify");
const loadStats = () => import("./pages/Stats");
const loadRev = () => import("./pages/Rev");
const loadPublicAccount = () => import("./pages/PublicAccount");
const loadClaim = () => import("./pages/Claim");
const loadAdmin = () => import("./pages/Admin");
const loadAdminAccount = () => import("./pages/AdminAccount");
const loadLevelPreview = () => import("./pages/LevelPreview");
const loadPayouts = () => import("./pages/Payouts");
const loadSettings = () => import("./pages/Settings");
const loadWallet = () => import("./pages/Wallet");
const loadTerms = () => import("./pages/Terms");
const loadInvite = () => import("./pages/Invite");
const loadEarly = () => import("./pages/Early");
const loadSandbox = () => import("./pages/Sandbox");
const loadSandboxDocs = () => import("./pages/SandboxDocs");
const loadCompetition = () => import("./pages/Competition");
const loadMiniApp = () => import("./pages/MiniApp");
const loadDesk = () => import("./pages/Desk");
const loadSocial = () => import("./pages/Social");
const Landing = lazy(async () => ({ default: (await loadLanding()).Landing }));
const Challenges = lazy(async () => ({ default: (await loadChallenges()).Challenges }));
const ChallengeFaq = lazy(async () => ({ default: (await loadChallengeInfo()).ChallengeFaq }));
const ChallengeMarkets = lazy(async () => ({ default: (await loadChallengeInfo()).ChallengeMarkets }));
const ChallengeRules = lazy(async () => ({ default: (await loadChallengeInfo()).ChallengeRules }));
const Terminal = lazy(async () => ({ default: (await loadTerminal()).Terminal }));
const Barracks = lazy(async () => ({ default: (await loadBarracks()).Barracks }));
const Revive = lazy(async () => ({ default: (await loadRevive()).Revive }));
const Leaderboard = lazy(async () => ({ default: (await loadLeaderboard()).Leaderboard }));
const Verify = lazy(async () => ({ default: (await loadVerify()).Verify }));
const Stats = lazy(async () => ({ default: (await loadStats()).Stats }));
const Rev = lazy(async () => ({ default: (await loadRev()).Rev }));
const PublicAccount = lazy(async () => ({ default: (await loadPublicAccount()).PublicAccount }));
const Claim = lazy(async () => ({ default: (await loadClaim()).Claim }));
const Admin = lazy(async () => ({ default: (await loadAdmin()).Admin }));
const AdminAccount = lazy(async () => ({ default: (await loadAdminAccount()).AdminAccount }));
const LevelPreview = lazy(async () => ({ default: (await loadLevelPreview()).LevelPreview }));
const Payouts = lazy(async () => ({ default: (await loadPayouts()).Payouts }));
const Settings = lazy(async () => ({ default: (await loadSettings()).Settings }));
const Wallet = lazy(async () => ({ default: (await loadWallet()).Wallet }));
const Terms = lazy(async () => ({ default: (await loadTerms()).Terms }));
const Invite = lazy(async () => ({ default: (await loadInvite()).Invite }));
const Early = lazy(async () => ({ default: (await loadEarly()).Early }));
const Sandbox = lazy(async () => ({ default: (await loadSandbox()).Sandbox }));
const SandboxDocs = lazy(async () => ({ default: (await loadSandboxDocs()).SandboxDocs }));
const Competition = lazy(async () => ({ default: (await loadCompetition()).Competition }));
const MiniHome = lazy(async () => ({ default: (await loadMiniApp()).MiniHome }));
const MiniLayout = lazy(async () => ({ default: (await loadMiniApp()).MiniLayout }));
const MiniLeaderboard = lazy(async () => ({ default: (await loadMiniApp()).MiniLeaderboard }));
const MiniPayout = lazy(async () => ({ default: (await loadMiniApp()).MiniPayout }));
const MiniProgress = lazy(async () => ({ default: (await loadMiniApp()).MiniProgress }));
const MiniShare = lazy(async () => ({ default: (await loadMiniApp()).MiniShare }));
const MiniStart = lazy(async () => ({ default: (await loadMiniApp()).MiniStart }));
const MiniTrade = lazy(async () => ({ default: (await loadMiniApp()).MiniTrade }));
const MiniTrader = lazy(async () => ({ default: (await loadMiniApp()).MiniTrader }));
const MiniDesk = lazy(async () => ({ default: (await loadDesk()).MiniDesk }));
const SocialFeed = lazy(async () => ({ default: (await loadSocial()).SocialFeed }));
const SocialNotifications = lazy(async () => ({ default: (await loadSocial()).SocialNotifications }));
const SocialPost = lazy(async () => ({ default: (await loadSocial()).SocialPost }));
const SocialProfile = lazy(async () => ({ default: (await loadSocial()).SocialProfile }));
const SocialSearch = lazy(async () => ({ default: (await loadSocial()).SocialSearch }));
const READY = [loadChallenges, () => import("./worlds/fusion/Accounts"), () => import("./worlds/fusion/Boards"), loadTerminal, loadChallengeInfo, loadSettings, loadWallet];
/** One after another, a moment after the page is up, so they never compete with what is on screen. */
function usePagesReady() {
  useEffect(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let live = true;
    const t = window.setTimeout(async () => { for (const load of READY) if (live) await load().catch(() => undefined); }, 2500);
    return () => { live = false; window.clearTimeout(t); };
  }, []);
}

// Its own chart library, needed on this page only.
const CalledIt = lazy(async () => ({ default: (await import("./pages/CalledIt")).CalledIt }));

function WalletRoot({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const wallets = useMemo<Adapter[]>(() => ensureInjectedWallets(DEV_WALLET ? [new DevWalletAdapter()] : []), []);
  if (usesFarcasterWallet(pathname, { wallet: FARCASTER_WALLET_ENABLED, trading: MINIAPP_TRADING })) {
    return <FarcasterWalletBoundary wallets={wallets}>{children}</FarcasterWalletBoundary>;
  }
  return (
    <ConnectionProvider endpoint={SOLANA_RPC}>
      <WalletProvider wallets={wallets} autoConnect>{children}</WalletProvider>
    </ConnectionProvider>
  );
}

export function App() {
  // PrivyApp is a pass-through unless a public Privy app id is known (build-time VITE_PRIVY_APP_ID or GET /health). The browser-wallet provider stays mounted either way.
  return (
    <PrivyApp>
      <WalletRoot>
        <SessionProvider>
          <Shell />
        </SessionProvider>
      </WalletRoot>
    </PrivyApp>
  );
}

const TradeRoute = () => { const { id = "" } = useParams(); return <MiniTrade id={id} />; };
const TraderRoute = () => { const { handle = "" } = useParams(); return <MiniTrader handle={handle} />; };
const PayoutRoute = () => { const { id = "" } = useParams(); return <MiniPayout id={id} />; };
const ProgressRoute = () => { const { id = "" } = useParams(); return <MiniProgress id={id} />; };

function Shell() {
  const { pathname } = useLocation();
  const W = useWorld();
  const landing = pathname === "/";
  // /early is a standalone waitlist page: no app nav, no footer. The centered logo links home.
  const bare = pathname.replace(/\/+$/, "") === "/early";
  const mini = pathname === "/m" || pathname.startsWith("/m/");
  // Garuda Social has its own bottom bar, so the app's mobile nav and footer stay off there.
  const socialPage = pathname === "/social" || pathname.startsWith("/social/");
  useRevealAll();
  usePagesReady();
  // The pages people open next, loaded quietly: their own accounts right after sign-in, the public ones when idle.
  const { signedIn, wallet } = useSession();
  useEffect(() => {
    if (!signedIn || mini) return;
    warm("challenges", () => api.challenges());
    warm("payouts", () => api.payouts());
  }, [signedIn, wallet, mini]);
  useEffect(() => {
    if (landing || mini || bare) return;
    const t = window.setTimeout(() => {
      warm("verify", () => api.transparency());
      warm("stats", () => api.stats());
      warm("leaderboard", async () => (await api.leaderboard()).rows);
    }, 1500);
    return () => window.clearTimeout(t);
  }, [landing, mini, bare, wallet]);
  return (
    <>
      <PageviewTracker />
      <JourneyTracker />
      <EmailPrompt />
      <SignInDialog />
      {!bare && !mini && <ReferralCapture />}
      {W?.Backdrop && !bare && !mini && <W.Backdrop pathname={pathname} />}
      {!bare && !mini && (W?.Top ? <W.Top landing={landing} /> : <><TopBar landing={landing} /><SectionNav /><BackLink /></>)}
      <Suspense fallback={<PageSkeleton kind={pathname.startsWith("/terminal") ? "terminal" : "cards"} />}>
      <Routes>
        <Route path="/" element={W?.Landing ? <W.Landing /> : <Landing />} />
        <Route path="/challenges/rules" element={<ChallengeRules />} />
        <Route path="/challenges/markets" element={<ChallengeMarkets />} />
        <Route path="/challenges/faq" element={<ChallengeFaq />} />
        <Route path="/challenges" element={<Challenges />} />
        {/* The Demo tab is gone; the free Demo card lives on /challenges. Old links land there. */}
        <Route path="/demo" element={<Navigate to="/challenges" replace />} />
        <Route path="/terminal" element={<Terminal />} />
        <Route path="/terminal/:id" element={<Terminal />} />
        <Route path="/barracks" element={W?.Accounts ? <W.Accounts /> : <Barracks />} />
        <Route path="/barracks/:id" element={W?.Accounts ? <W.Accounts /> : <Barracks />} />
        <Route path="/revive/:id" element={<Revive />} />
        <Route path="/leaderboard" element={W?.Leaderboard ? <W.Leaderboard /> : <Leaderboard />} />
        <Route path="/verify" element={<Verify />} />
        <Route path="/stats" element={<Stats />} />
        {/* Internal calculator. Intentionally absent from TopBar and MobileNav. */}
        <Route path="/rev" element={<Rev />} />
        <Route path="/a/:id" element={<PublicAccount />} />
        <Route path="/claim" element={<Claim />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/admin/accounts/:id" element={<AdminAccount />} />
        <Route path="/preview/level-up" element={<LevelPreview />} />
        <Route path="/payouts" element={W?.Payouts ? <W.Payouts /> : <Payouts />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/wallet" element={<Wallet />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/invite" element={<Invite />} />
        <Route path="/calledit" element={<CalledIt />} />
        <Route path="/competition" element={<Competition />} />
        <Route path="/early" element={<Early />} />
        <Route path="/sandbox" element={<Sandbox />} />
        <Route path="/sandbox/docs" element={<SandboxDocs />} />
        <Route path="/social" element={<SocialFeed />} />
        <Route path="/social/u/:handle" element={<SocialProfile />} />
        <Route path="/social/p/:id" element={<SocialPost />} />
        <Route path="/social/notifications" element={<SocialNotifications />} />
        <Route path="/social/search" element={<SocialSearch />} />
        <Route path="/m" element={<MiniLayout />}>
          <Route index element={<MiniHome />} />
          <Route path="leaderboard" element={<MiniLeaderboard />} />
          <Route path="trade/:id" element={<TradeRoute />} />
          <Route path="trader/:handle" element={<TraderRoute />} />
          <Route path="payout/:id" element={<PayoutRoute />} />
          <Route path="challenge/:id" element={<ProgressRoute />} />
          <Route path="start" element={<MiniStart />} />
          <Route path="share" element={<MiniShare />} />
          <Route path="desk" element={<MiniDesk />} />
          <Route path="desk/:id" element={<MiniDesk />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      {!bare && !mini && !socialPage && !(landing && W) && (W?.MobileNav ? <W.MobileNav /> : <MobileNav />)}
    </>
  );
}
