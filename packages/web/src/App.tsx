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
import { Landing } from "./pages/Landing";
import { Challenges } from "./pages/Challenges";
import { ChallengeFaq, ChallengeMarkets, ChallengeRules } from "./pages/ChallengeInfo";
import { Terminal } from "./pages/Terminal";
import { Barracks } from "./pages/Barracks";
import { Revive } from "./pages/Revive";
import { Leaderboard } from "./pages/Leaderboard";
import { Verify } from "./pages/Verify";
import { Stats } from "./pages/Stats";
import { Rev } from "./pages/Rev";
import { PublicAccount } from "./pages/PublicAccount";
import { Claim } from "./pages/Claim";
import { Admin } from "./pages/Admin";
import { AdminAccount } from "./pages/AdminAccount";
import { LevelPreview } from "./pages/LevelPreview";
import { Payouts } from "./pages/Payouts";
import { Settings } from "./pages/Settings";
import { Wallet } from "./pages/Wallet";
import { Terms } from "./pages/Terms";
import { Invite } from "./pages/Invite";
import { Early } from "./pages/Early";
import { Sandbox } from "./pages/Sandbox";
import { SandboxDocs } from "./pages/SandboxDocs";
import { Competition } from "./pages/Competition";
import { MiniHome, MiniLayout, MiniLeaderboard, MiniPayout, MiniProgress, MiniShare, MiniStart, MiniTrade, MiniTrader } from "./pages/MiniApp";
import { MiniDesk } from "./pages/Desk";
import { SocialFeed, SocialNotifications, SocialPost, SocialProfile, SocialSearch } from "./pages/Social";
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
        <Route path="/calledit" element={<Suspense fallback={<PageSkeleton kind="cards" />}><CalledIt /></Suspense>} />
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
      {!bare && !mini && !socialPage && (W?.MobileNav ? <W.MobileNav /> : <MobileNav />)}
    </>
  );
}
