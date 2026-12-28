import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { api, ApiError, errorText } from "../lib/api";
import { CLAIM_STEP_TEXT, claimWithKnight, type ClaimStep } from "../lib/claimMint";
import { usePoll } from "../lib/hooks";
import { useSession } from "../lib/session";
import { STEP_TEXT, usePurchase } from "../lib/usePurchase";
import { CARD_SANDBOX } from "../lib/config";
import { journeyStep } from "../lib/journey";
import { cardFundAmountUsd, cardFundNote, isFundingCancel, quoteExpired, waitForUsdc } from "../lib/cardFund";
import { assertCanFinishCheckout, isMainnet, mainnetConnection, readUsdcBalance, sponsorMode } from "../lib/pay";
import { usePrivyState } from "../lib/privyState";
import { eligibilityFor } from "../lib/eligibility";
import { artKey, levelName, levelOfTier, randomKnightName, type ArtKey } from "../lib/knight";
import { PAID_TIER_ORDER, bestDayMaxShareForTier } from "@garuda/rules";
import { maxPublishedLeverage, tierFacts, tierHeadlines } from "../lib/tierFacts";
import { pct, shortAddr, usd } from "../lib/format";
import { squireLaunch } from "../lib/squire";
import { MAX_PER_CHECKOUT, clampQuantity, maxQuantity, quantityLabel, totalUsd } from "../lib/quantity";
import { checkoutQuantity, codeBoxFor, codeErrorText, discountSummary, isDiscountCode, isWalletAlreadyClaimed, normaliseCode, type CodeCheck } from "../lib/claimCode";
import { CONFIRMING_LABEL, checkoutExplorerUrl, checkoutNetworkLabel, knightMintLabel, showConfirmingSpinner, type KnightMintStatus } from "../lib/checkoutTransition";
import type { Health, PaymentInstructions, PurchaseAllowance, Rules, TierId, TierSpec } from "../lib/types";
import { Check, KnightImg, Lock, Logo, Spark } from "../components/Art";
import { CheckoutTransition, ConfirmDots } from "../components/CheckoutTransition";
import { WalletButton } from "../components/TopBar";
import { PageSkeleton } from "../components/Skeleton";
import { DotStar } from "../components/DotStar";
import { earnFor, formatPoints, pointsUsdText, previewPoints, usePoints } from "../lib/points";

export { opensLabel, squireLaunch } from "../lib/squire";

const TINT: Record<string, string> = { demo: "188,182,184", pixel_knight: "92,214,168", squire: "217,211,212", knight: "143,133,255", paladin: "90,190,255", ascended: "255,150,30" };
const PAID: TierId[] = [...PAID_TIER_ORDER];

const lvl = (t: TierId): ArtKey => (t === "demo" ? 1 : artKey(t));
const tierTitle = (t: TierId): string => (t === "pixel_knight" ? "Pixel Knight" : t === "demo" ? "Demo" : levelName(levelOfTier(t)));

export function Challenges({ surface = "page" }: { surface?: "page" | "mini" } = {}) {
  const mini = surface === "mini";
  const { rules, signedIn, health, connected, wallet: address, walletLabel, paySigner } = useSession();
  const { connection } = useConnection();
  const [params] = useSearchParams();
  const nav = useNavigate();
  // The free Demo card sits with the paid tiers on the Challenges tab (there is no separate Demo tab any more).
  const [tab, setTab] = useState<"challenges" | "revive">(params.get("tab") === "revive" ? "revive" : "challenges");
  const [sel, setSel] = useState<TierId | null>((params.get("tier") as TierId | null) ?? null);
  const [openTier, setOpenTier] = useState<TierId | null>(null);
  const [wlOpen, setWlOpen] = useState<TierId | null>(null);
  // Refetch when the session wallet appears, so an allowlisted wallet picks up testSlot without waiting on the interval.
  const launchQ = usePoll(() => api.launch(), 15_000, signedIn && address ? address : "anon", true);
  const launch = launchQ.data ?? null;
  const wl = new Set<TierId>(launch?.waitlist ?? []);
  const sq = launch?.squire;
  const sqView = sq ? squireLaunch(sq) : undefined;
  const pk = launch?.pixelKnight;
  const pkView = pk ? squireLaunch(pk) : undefined;
  const cardsRef = useRef<HTMLDivElement>(null);
  // A ?tier= link to a waitlisted tier opens its waitlist form instead of checkout.
  useEffect(() => {
    if (sel && wl.has(sel)) {
      setWlOpen(sel);
      setSel(null);
      cardsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [sel, launch]); // eslint-disable-line react-hooks/exhaustive-deps
  const [name, setName] = useState(() => randomKnightName());
  const [agree, setAgree] = useState(false);
  const [minted, setMinted] = useState<{ challengeId: string; tier: TierId; name: string; count: number } | null>(null);
  const [qty, setQty] = useState(1);
  const [paid, setPaid] = useState<PaidCheckout | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoErr, setDemoErr] = useState<string | null>(null);
  const buy = usePurchase();
  // "Have a code?": a Squire claim code applied to this checkout (docs/prd/checkout-claim-code.md).
  const [appliedCode, setAppliedCode] = useState<CodeCheck | null>(null);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [claimStep, setClaimStep] = useState<ClaimStep | null>(null);
  const payRef = useRef<HTMLDivElement>(null);
  // Garuda Points (docs/prd/points.md): the balance and the "Use points" toggle. The server prices the order.
  const pts = usePoints(address, signedIn);
  const [usePts, setUsePts] = useState(false);

  const list = usePoll(() => api.challenges(), 15_000, "ch-list", signedIn);
  const wounded = (list.data ?? []).filter((c) => c.status === "wounded");
  // What the wallet may still buy of the selected tier (per-wallet cap). Older servers have no route: ignore.
  const [allowance, setAllowance] = useState<PurchaseAllowance | null>(null);
  useEffect(() => {
    setAllowance(null);
    if (!signedIn || !sel || sel === "demo") return;
    let live = true;
    api.purchaseAllowance(sel).then((a) => live && setAllowance(a), () => undefined);
    return () => {
      live = false;
    };
  }, [signedIn, sel, address, minted]);

  useEffect(() => {
    if (sel && payRef.current) payRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [sel]);

  if (!rules) return <PageSkeleton kind="cards" />;
  const tiers = rules.tiers;
  const common = rules.common;
  const saleBlocked = (sel === "squire" && sq !== undefined && !sqView?.open) || (sel === "pixel_knight" && pk !== undefined && !pkView?.open);
  const chosen = sel && sel !== "demo" && !wl.has(sel) && !saleBlocked ? tiers[sel] : undefined;
  const elig = chosen ? eligibilityFor(chosen.id) : undefined;
  const saleLeft = chosen?.id === "squire" && sq && !sq.testSlot ? sq.left : chosen?.id === "pixel_knight" && pk ? pk.left : undefined;
  const maxQty = maxQuantity({ saleLeft, walletLeft: allowance?.tier === chosen?.id ? allowance?.left : undefined });
  const codeBox = codeBoxFor(chosen?.id) && !minted;
  // A free Squire code opens one account for $0. A discount code keeps the quantity and takes money off the whole order.
  const codeApplied = codeBox && appliedCode !== null && !isDiscountCode(appliedCode);
  const discountCode = codeBox && isDiscountCode(appliedCode) ? appliedCode : null;
  const quantity = checkoutQuantity(clampQuantity(qty, maxQty), codeApplied);

  async function startDemo() {
    setDemoBusy(true);
    setDemoErr(null);
    try {
      const c = await api.createDemo(undefined, address ?? undefined);
      nav(`/terminal/${c.id}`);
    } catch (e) {
      setDemoErr(errorText(e));
      setDemoBusy(false);
    }
  }

  function choose(t: TierId) {
    setMinted(null);
    setPaid(null);
    buy.reset();
    setQty(1);
    setAppliedCode(null);
    setClaimErr(null);
    setSel(t);
  }

  /** One path for USDC and card. `fund` runs between the quote and the payment, so both end in the same receipt and account. */
  async function pay(fund?: FundStep) {
    if (!chosen || !elig) return;
    const knightName = name.trim().slice(0, 24) || undefined;
    journeyStep(fund ? "pay_card" : "pay_usdc", chosen.id);
    try {
      const quoteBox: { current: PaymentInstructions | null } = { current: null };
      const getQuote = () => api.quoteChallenge(chosen.id, knightName, undefined, quantity, discountCode?.code, usePts && (pts.view?.balance ?? 0) > 0);
      const order = await buy.run(async () => {
        const first = await getQuote();
        const q = fund ? await fund(first, getQuote) : first;
        quoteBox.current = q;
        return q;
      });
      const count = order.quantity ?? quoteBox.current?.quantity ?? 1;
      setPaid({ amountUsd: order.amountUsd, signature: order.signature, cluster: quoteBox.current?.cluster, knightMint: order.knightMint, quantity: count, discountCode: quoteBox.current?.discountCode, discountUsd: quoteBox.current?.discountUsd, pointsUsed: quoteBox.current?.pointsUsed, pointsUsd: quoteBox.current?.pointsUsd, pointsEarned: earnFor(order.amountUsd) });
      setUsePts(false);
      void pts.refresh();
      setMinted({ challengeId: order.challengeId ?? "", tier: chosen.id, name: knightName ?? "Sir Unnamed", count });
    } catch {
      /* buy.error shows it */
    }
  }

  // The quantity changed while a discount code is applied: ask the server for the new price (the code may not fit any more).
  async function recheckCode(q: number) {
    if (!chosen || !discountCode) return;
    setClaimBusy(true);
    setClaimErr(null);
    try {
      setAppliedCode(await api.checkCode(discountCode.code, chosen.id, q));
    } catch (e) {
      setClaimErr(codeErrorText(e));
      setAppliedCode(null);
    } finally {
      setClaimBusy(false);
    }
  }

  async function claimWithCode() {
    if (!chosen || chosen.id !== "squire" || !appliedCode) return;
    const knightName = name.trim().slice(0, 24) || undefined;
    setClaimBusy(true);
    setClaimErr(null);
    try {
      // The wallet signs the knight mint and pays only the Solana network fee and rent ($0 USDC): docs/prd/claim-knight-mint.md.
      const out = await claimWithKnight(appliedCode.code, knightName, "squire", { signer: paySigner, connection }, setClaimStep);
      setPaid({ amountUsd: 0, quantity: 1, code: appliedCode.code, cluster: out.cluster, signature: out.signature, ...(out.asset ? { knightMint: "minted" as const } : {}) });
      setMinted({ challengeId: out.state.id, tier: "squire", name: out.state.knight || knightName || "Squire", count: 1 });
    } catch (e) {
      // A code problem clears the applied code; a wallet problem (declined, no SOL) keeps it so the user can retry.
      if (e instanceof ApiError) {
        setClaimErr(codeErrorText(e));
        if (e.reason || isWalletAlreadyClaimed(e)) setAppliedCode(null);
      } else {
        setClaimErr(errorText(e));
      }
    } finally {
      setClaimBusy(false);
      setClaimStep(null);
    }
  }

  const step = minted ? 3 : sel && sel !== "demo" ? 2 : 1;
  const connectedOk = connected && signedIn;

  return (
    <main className={mini ? "pg-challenges mini-start" : "pg-challenges"} data-testid={mini ? "mini-checkout" : "challenges"}>
      {mini && (
        <div className="knight-stack" data-testid="knight-stack">
          {PAID.map((t) => {
            const spec = tiers[t];
            const input = {
              accountSize: spec.accountSize,
              fee: spec.fee,
              profitTargetPct: common.profitTargetPct,
              maxDrawdownPct: common.maxDrawdownPct,
              dailyLossPct: common.dailyLossPct,
              profitSplit: common.profitSplit,
              minTradingDays: common.minTradingDays,
              bestDayMaxShare: bestDayMaxShareForTier(t),
              maxLeverage: maxPublishedLeverage(rules.markets),
            };
            const headlines = tierHeadlines(input);
            const facts = tierFacts(input);
            const open = openTier === t;
            const waiting = wl.has(t);
            const capped = t === "squire" ? sqView : t === "pixel_knight" ? pkView : undefined;
            const saleClosed = capped !== undefined && !capped.open;
            return (
              <article key={t} className={`knight-row${open ? " open" : ""}`} data-testid={`knight-card-${t}`} data-open={open ? "true" : "false"}>
                <button type="button" className="knight-sum" aria-expanded={open} onClick={() => setOpenTier(open ? null : t)}>
                  <KnightImg level={lvl(t)} variant="card" size={72} alt="" />
                  <span className="knight-sum-copy">
                    <span className="knight-sum-top"><b>{spec.name}</b><b className="knight-price">{usd(spec.fee, spec.fee % 1 ? 2 : 0)}</b></span>
                    {headlines.map((f) => (
                      <span key={f.label} className="knight-sum-line"><span>{f.label}</span><span>{f.value}</span></span>
                    ))}
                  </span>
                </button>
                <div className="knight-more">
                  <div className="knight-more-inner">
                    <dl>
                      {facts.map((f) => (
                        <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>
                      ))}
                    </dl>
                    {waiting ? (
                      <Link className="btn btn-fire" to="/challenges">Open on garuda.markets</Link>
                    ) : (
                      <button type="button" className="btn btn-fire" disabled={saleClosed} onClick={() => choose(t)} data-testid={`mini-buy-${t}`}>
                        {saleClosed ? capped?.btn : sel === t ? "Checkout below" : "Buy"}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {!mini && (
        <button className="promo" onClick={() => { setTab("challenges"); setSel("ascended"); }} data-testid="promo-ascended">
          <KnightImg level={4} variant="card" fill alt="" />
          <div className="promo-shade" />
          <div className="promo-copy">
            <h3>Ascended Trial: our biggest account</h3>
            <p>{usd(tiers.ascended.accountSize)} account. {pct(common.profitSplit, 0)} profit split.</p>
          </div>
          <span className="wbtn">{wl.has("ascended") ? "Join waitlist" : "View challenge"}</span>
        </button>
      )}
      {!mini && <DevnetNote chain={health?.chain} />}
      {!mini && (
        <div className="tabrow">
          <div className="seg2" role="tablist">
            {(["challenges", "revive"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>
      )}

      {!mini && (tab === "revive" ? (
        <div className="panel" style={{ padding: 24 }}>
          <div className="lbl">Wounded knights</div>
          {wounded.length === 0 ? <p className="mute" style={{ marginTop: 10 }}>{connectedOk ? "None of your knights are wounded." : "Sign in to see knights that can be revived."}</p> : (
            <div className="revive-list">
              {wounded.map((c) => (
                <Link key={c.id} to={`/revive/${c.id}`} className="rl-row">
                  <KnightImg level={lvl(c.tier)} state="wounded" size={44} />
                  <b>{c.knight}</b>
                  <span className="mute">{tiers[c.tier].name} Trial · {usd(c.risk.startingBalance)}</span>
                  <span className="chip">Revive {usd(tiers[c.tier].reviveFee, 2)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="cards" ref={cardsRef}>
          <TierCard
            id="demo"
            spec={tiers.demo}
            rules={rules}
            pill={{ kind: "", text: "Open to all" }}
            note="Practice account, no knight"
            btn={demoBusy ? "Starting..." : "Start Demo"}
            onPick={connectedOk ? () => void startDemo() : undefined}
            disabled={demoBusy}
            needWallet={!connectedOk}
          />
          {PAID.map((t) => {
              const spec = tiers[t];
              const e = eligibilityFor(t);
              const note = t === "pixel_knight"
                ? "Opens your Pixel Knight challenge account. Funded at $1,000. Does not level up."
                : `Opens your ${spec.name} challenge account. Funded at ${spec.name} Lv.1`;
              if (wl.has(t)) {
                return (
                  <TierCard key={t} id={t} spec={spec} rules={rules} pill={{ kind: "", text: "Waitlist" }} note={note} btn="Join waitlist" selected={wlOpen === t} onPick={() => setWlOpen(t)}>
                    {wlOpen === t && <WaitlistForm tier={t} name={spec.name} />}
                  </TierCard>
                );
              }
              const capped = t === "squire" && sq && sqView ? { state: sq.state, view: sqView } : t === "pixel_knight" && pk && pkView ? { state: pk.state, view: pkView } : undefined;
              if (capped) {
                const l = capped.view;
                return (
                  <TierCard key={t} id={t} spec={spec} rules={rules} pill={{ kind: capped.state === "open" ? "ok" : "", text: l.pill }} note={note} btn={l.btn} selected={sel === t} disabled={!l.open}
                    onPick={l.open ? () => choose(t) : undefined} />
                );
              }
              return (
                <TierCard
                  key={t}
                  id={t}
                  spec={spec}
                  rules={rules}
                  pill={e.pill}
                  locked={e.locked}
                  selected={sel === t}
                  note={note}
                  btn={e.locked ? "Locked" : "Pay & start"}
                  onPick={e.locked ? undefined : () => choose(t)}
                />
              );
            })}
        </div>
      ))}
      {demoErr && <div className="dn note" style={{ textAlign: "center", marginTop: 12 }}>{demoErr}</div>}

      {tab !== "revive" && (
        <>
          <div className="stepper" ref={payRef} style={{ margin: "44px 0 18px" }}>
            <div className={`s ${step > 1 ? "done" : "on"}`}><b>{step > 1 ? "✓" : "1"}</b>Choose</div>
            <i className="ln" />
            <div className={`s ${step === 2 ? "on" : step > 2 ? "done" : ""}`}><b>{step > 2 ? "✓" : "2"}</b>Pay</div>
            <i className="ln" />
            <div className={`s ${step === 3 ? "on" : ""}`}><b>3</b>Reveal</div>
          </div>
          <div className="row2">
            <PayPanel
              chosen={chosen}
              name={name}
              setName={setName}
              agree={agree}
              setAgree={setAgree}
              onPay={() => void (codeApplied ? claimWithCode() : pay())}
              onPayCard={(fund) => pay(fund)}
              code={{
                show: codeBox,
                applied: codeBox ? appliedCode : null,
                tier: chosen?.id ?? "squire",
                quantity,
                onApply: (c) => setAppliedCode(c),
                onRemove: () => { setAppliedCode(null); setClaimErr(null); },
                busy: claimBusy,
                busyText: claimStep ? CLAIM_STEP_TEXT[claimStep] : undefined,
                error: claimErr,
              }}
              points={{
                show: Boolean(chosen) && !codeApplied && signedIn && pts.view !== null,
                balance: pts.view?.balance ?? 0,
                on: usePts,
                setOn: setUsePts,
              }}
              buy={buy}
              done={Boolean(minted)}
              walletName={walletLabel ?? undefined}
              address={address ?? undefined}
              signedIn={connectedOk}
              chain={health?.chain}
              mainnet={Boolean(sq?.checkout || pk?.checkout)}
              paid={paid}
              tierName={chosen?.name ?? (minted ? tiers[minted.tier].name : undefined)}
              knightName={minted?.name ?? name}
              quantity={quantity}
              maxQuantity={maxQty}
              setQuantity={(n) => { const next = clampQuantity(n, maxQty); setQty(next); if (discountCode && next !== quantity) void recheckCode(next); }}
            />
            <Reveal tier={minted?.tier ?? chosen?.id} minted={minted} rules={rules} name={name} spec={chosen} />
          </div>
        </>
      )}
    </main>
  );
}

function TierCard({ id, spec, rules, pill, note, btn, locked, selected, onPick, disabled, needWallet, children }: { id: TierId; spec: TierSpec; rules: Rules; pill: { kind: string; text: string }; note: string; btn: string; locked?: boolean; selected?: boolean; onPick?: () => void; disabled?: boolean; needWallet?: boolean; children?: ReactNode }) {
  const c = rules.common;
  const demo = id === "demo";
  return (
    <div className={`cd ${locked ? "lk" : ""} ${selected ? "sel" : ""} ${demo ? "demo" : "bleed"}`} style={{ ["--t" as string]: TINT[id] }} data-testid={`tier-${id}`}>
      {!demo && <KnightImg level={lvl(id)} variant="card" fill alt="" />}
      <div className="cd-shade" />
      <div className="cd-body">
      <div className="ic">
        {demo ? (
          <div className="demo-ic"><Logo h={30} /></div>
        ) : null}
        {locked && <span className="lkb"><Lock /></span>}
      </div>
      <div className="cn">{demo ? "Demo Account" : `${spec.name} Trial`}</div>
      <div className="cp">
        <b>{demo ? "$0" : usd(spec.fee)}</b>
        <span>{demo ? "Free" : "One-Time"}</span>
      </div>
      <span className={`pill ${pill.kind}`}>
        {pill.kind === "lock" && <Lock />}
        {pill.kind === "ok" && <Check />}
        {pill.text}
      </span>
      <div className="hr" />
      <Row k="Account size" v={`${spec.accountSize.toLocaleString("en-US")} USDC`} />
      <Row k="Profit target" v={pct(c.profitTargetPct, 0)} />
      <Row k="Max drawdown" v={pct(c.maxDrawdownPct, 0)} />
      <Row k="Drawdown type" v="static" />
      <Row k="Daily loss limit" v={pct(c.dailyLossPct, 0)} />
      <Row k={demo ? "Leads to funding" : "Profit split"} v={demo ? "No" : pct(c.profitSplit, 0)} />
      <Row k="Time limit" v="None" />
      <button className={`cbtn ${locked ? "dis" : ""}`} disabled={locked || disabled || (!onPick && !needWallet)} onClick={onPick} data-testid={`pick-${id}`}>
        {locked && <Lock />} {needWallet && demo ? "Connect to start" : btn}
      </button>
      <div className="cnote">{note}</div>
      {children}
      </div>
    </div>
  );
}

function WaitlistForm({ tier, name }: { tier: TierId; name: string }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function join(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const out = await api.joinWaitlist(tier, email.trim());
      setMsg(out.status === "already" ? `You are already on the ${name} waitlist.` : `You are on the ${name} waitlist.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  if (msg) return <div className="wl-done note" data-testid={`waitlist-done-${tier}`} style={{ marginTop: 10 }}>{msg}</div>;
  return (
    <form className="wl-form" onSubmit={(e) => void join(e)} data-testid={`waitlist-${tier}`} style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10, width: "100%" }}>
      <input type="email" required placeholder="you@email.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label={`Email for the ${name} waitlist`} style={{ width: "100%", boxSizing: "border-box", minWidth: 0, padding: "9px 12px", borderRadius: 10, border: "1px solid rgba(255,255,255,.18)", background: "rgba(0,0,0,.45)", color: "inherit", font: "inherit" }} />
      <button className="btn btn-fire btn-sm" type="submit" style={{ width: "100%" }} disabled={busy || !email.trim()}>{busy ? "Joining..." : "Join waitlist"}</button>
      {err && <div className="dn note" role="alert" style={{ flexBasis: "100%" }}>{err}</div>}
    </form>
  );
}

function DevnetNote({ chain }: { chain: Health["chain"] }) {
  if (!chain || chain === "off" || chain === "stub") return null;
  const mint = chain.usdcMint;
  const short = mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint;
  const sol = chain.solFaucet ?? "https://faucet.solana.com";
  return (
    <aside className="devnet-note" data-testid="devnet-note">
      <b>Solana · USDC</b>
      <p>Fees are paid in USDC on Solana from Phantom, Solflare, or Backpack.</p>
      {chain.usdcFaucet ? (
        <p>Get USDC from the <a href={chain.usdcFaucet} target="_blank" rel="noreferrer">Circle faucet</a>. Mint {short}.</p>
      ) : (
        <p>This server uses its own mint ({short}), not Circle USDC. An admin can airdrop it from the admin desk. The Circle faucet will not credit this mint.</p>
      )}
      <p>You also need a little SOL for the network fee. <a href={sol} target="_blank" rel="noreferrer">Solana faucet</a>.</p>
    </aside>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="rw">
    <span>{k}</span>
    <b>{v}</b>
  </div>
);

type PaidCheckout = {
  amountUsd: number;
  /** Accounts bought (multi-account checkout). */
  quantity?: number;
  signature?: string;
  cluster?: string;
  knightMint?: KnightMintStatus;
  /** Set when a claim code opened the account for $0. */
  code?: string;
  /** Set when a discount code took money off. amountUsd is already net. */
  discountCode?: string;
  discountUsd?: number;
  /** Garuda Points used on this order, and earned by it. */
  pointsUsed?: number;
  pointsUsd?: number;
  pointsEarned?: number;
};

function chainCluster(chain: unknown): string | null {
  return typeof chain === "object" && chain ? (chain as { cluster: string }).cluster : chain === "stub" ? "stub" : null;
}

function PayNotes({ chain, mainnet }: { chain: unknown; mainnet?: boolean }) {
  const net = chainCluster(chain);
  return (
    <>
      {net === "stub" && <div className="dim note mono" style={{ marginTop: 10 }}>Stub server: the payment is simulated, no wallet transfer happens.</div>}
      {net && net !== "stub" && <p className="devnet-note" data-testid="devnet-pay-note" style={{ marginTop: 12 }}>Paid in USDC on Solana.</p>}
    </>
  );
}

function PayReceipt({ paid, tierName, knightName, chain, mainnet }: { paid: PaidCheckout; tierName: string; knightName: string; chain: unknown; mainnet?: boolean }) {
  const explorer = checkoutExplorerUrl(paid.signature, paid.cluster);
  const mint = knightMintLabel(paid.knightMint);
  return (
    <div data-testid="pay-receipt">
      <div className="lbl">Step 2</div>
      <div className="pay-ok">
        <span className="pay-tick" aria-hidden><Check /></span>
        <div>
          <h3>{paid.code ? "Code redeemed" : "Payment confirmed"}</h3>
          <p className="mute" data-testid="receipt-what">{knightName ? `${knightName} · ` : ""}{quantityLabel(`${tierName} Trial`, paid.quantity ?? 1)}</p>
        </div>
      </div>
      <div className="pay-amt">
        <span className="lbl">Amount paid</span>
        <b>{usd(paid.amountUsd, 2)} <span>USDC</span></b>
      </div>
      <div className="line"><span>Status</span><b><i className="pay-status-dot" aria-hidden />Confirmed</b></div>
      <div className="line"><span>Network</span><b>{checkoutNetworkLabel(paid.cluster)}</b></div>
      {paid.discountCode && paid.discountUsd ? (
        <div className="line" data-testid="receipt-discount"><span>Code <span className="mono">{paid.discountCode}</span></span><b className="up">-{usd(paid.discountUsd, 2)}</b></div>
      ) : null}
      {paid.pointsUsed ? (
        <div className="line pts-line" data-testid="receipt-points"><span>Points ({formatPoints(paid.pointsUsed)})</span><b>-{usd(paid.pointsUsd ?? paid.pointsUsed / 100, 2)}</b></div>
      ) : null}
      {paid.pointsEarned ? (
        <div className="line pts-line" data-testid="receipt-earned"><span>Points earned</span><b>+{formatPoints(paid.pointsEarned)}</b></div>
      ) : null}
      {paid.code ? (
        <div className="line" data-testid="receipt-code"><span>Claim code</span><b className="mono">{paid.code}</b></div>
      ) : (
        <div className="line"><span>Tx</span><b className="mono">{paid.signature ? shortAddr(paid.signature) : "—"}</b></div>
      )}
      {mint && <div className="line" data-testid="knight-mint"><span>Knight</span><b>{mint}</b></div>}
      {explorer && (
        <a className="btn btn-fire" style={{ width: "100%", marginTop: 18 }} href={explorer} target="_blank" rel="noreferrer" data-testid="view-explorer">
          View on explorer <span aria-hidden>↗</span>
        </a>
      )}
      <PayNotes chain={chain} mainnet={mainnet} />
    </div>
  );
}

type PointsProps = { show: boolean; balance: number; on: boolean; setOn: (v: boolean) => void };

/** Checkout points: the dotted star, the balance and a "Use points" switch. Points cover up to 50% after any code. */
function PointsBox({ balance, on, used, pulse, disabled, onToggle, earn }: { balance: number; on: boolean; used: number; pulse: number; disabled: boolean; onToggle: (v: boolean) => void; earn: number }) {
  const has = balance > 0;
  return (
    <div className={"pts-box" + (on && used > 0 ? " on" : "")} data-testid="points-box" data-state={on && used > 0 ? "applied" : has ? "available" : "empty"}>
      <DotStar size={34} cols={11} pulse={pulse} dim={!has} />
      <div className="pts-txt">
        <b data-testid="points-box-balance">{formatPoints(balance)} pts <span className="mute" style={{ fontWeight: 400 }}>({pointsUsdText(balance)})</span></b>
        <span data-testid="points-box-note">{on && used > 0 ? formatPoints(used) + " pts off this order" : has ? "Covers up to 50% of the order. Stacks with codes." : earn > 0 ? "This order earns " + formatPoints(earn) + " pts." : "Earn 10% back on every account."}</span>
      </div>
      <label className="pts-switch">
        <input type="checkbox" role="switch" checked={on && has} disabled={disabled || !has} onChange={(e) => onToggle(e.target.checked)} data-testid="points-toggle" aria-label="Use points" />
        <u />
        <span>Use points</span>
      </label>
    </div>
  );
}

type CodeProps = {
  show: boolean;
  applied: CodeCheck | null;
  tier: TierId;
  quantity: number;
  onApply: (c: CodeCheck) => void;
  onRemove: () => void;
  busy: boolean;
  /** Claim step shown on the button while the knight mint runs. */
  busyText?: string;
  error: string | null;
};

/** "Have a code?" on every paid tier. Apply validates with POST /claim/check and opens nothing. */
function CodeBox({ applied, tier, quantity, onApply, onRemove, busy, error, signedIn, disabled }: Omit<CodeProps, "show"> & { signedIn: boolean; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // A redeem that failed after Apply (code ran out meanwhile) clears the applied code; reopen so the error shows.
  useEffect(() => {
    if (error) setOpen(true);
  }, [error]);
  async function apply(ev?: FormEvent) {
    ev?.preventDefault();
    const code = normaliseCode(value);
    if (!code) {
      setErr("Enter a code.");
      return;
    }
    setChecking(true);
    setErr(null);
    try {
      const out = await api.checkCode(code, tier, quantity);
      onApply(out);
      setValue("");
    } catch (e) {
      setErr(codeErrorText(e));
    } finally {
      setChecking(false);
    }
  }
  const shown = err ?? error;
  if (applied) {
    return (
      <div className="code-box applied" data-testid="code-box" data-state="applied">
        <div className="code-ok" data-testid="code-applied">
          <Check />{" "}
          {isDiscountCode(applied)
            ? <span data-testid="code-applied-text">Code <b className="mono">{applied.code}</b> applied: {discountSummary(applied)}.</span>
            : <span data-testid="code-applied-text">Code <b className="mono">{applied.code}</b> applied: your Squire challenge is free.</span>}
        </div>
        <button type="button" className="code-link" onClick={() => { onRemove(); setOpen(false); }} disabled={busy || disabled} data-testid="code-remove">Remove</button>
      </div>
    );
  }
  if (!open && !shown) {
    return (
      <div className="code-box" data-testid="code-box" data-state="closed">
        <button type="button" className="code-link" onClick={() => setOpen(true)} disabled={disabled} data-testid="code-open">Have a code?</button>
      </div>
    );
  }
  return (
    <div className="code-box" data-testid="code-box" data-state={shown ? "error" : "open"}>
      <form className="code-row" onSubmit={(e) => void apply(e)}>
        <input
          value={value}
          onChange={(e) => { setValue(e.target.value); setErr(null); }}
          placeholder="Enter code"
          aria-label="Code"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={32}
          disabled={checking || busy || disabled}
          aria-invalid={shown ? true : undefined}
          data-testid="code-input"
        />
        <button type="submit" className="btn btn-ghost btn-sm" disabled={checking || busy || disabled || !signedIn || !value.trim()} data-testid="code-apply">
          {checking ? "Checking..." : "Apply"}
        </button>
      </form>
      {!signedIn && <div className="mute note" data-testid="code-signin">Sign in to use a code.</div>}
      {shown && <div className="dn note code-error" role="alert" data-testid="code-error">{shown}</div>}
    </div>
  );
}

/** Puts the USDC in the wallet for this quote. Returns the quote to pay: the same one, or a fresh one if it expired. */
type FundStep = (quote: PaymentInstructions, requote: () => Promise<PaymentInstructions>) => Promise<PaymentInstructions>;

function PayPanel({ chosen, name, setName, agree, setAgree, onPay, onPayCard, buy, done, walletName, address, signedIn, chain, mainnet, paid, tierName, knightName, quantity, maxQuantity: maxQty, setQuantity, code, points }: {
  chosen: TierSpec | undefined; name: string; setName: (s: string) => void; agree: boolean; setAgree: (b: boolean) => void; onPay: () => void; onPayCard: (fund: FundStep) => Promise<void>;
  buy: ReturnType<typeof usePurchase>; done: boolean; walletName?: string; address?: string; signedIn: boolean; chain: unknown; mainnet?: boolean;
  paid: PaidCheckout | null; tierName?: string; knightName: string; quantity: number; maxQuantity: number; setQuantity: (n: number) => void;
  code: CodeProps;
  points: PointsProps;
}) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!done) setRevealed(false);
  }, [done]);
  // The server's quote wins, but only while it is for the quantity on screen (a failed try can leave an old quote).
  const quoted = buy.quote && (buy.quote.quantity ?? 1) === quantity ? buy.quote.amountUsd : undefined;
  const applied = code.show ? code.applied : null;
  const codeApplied = Boolean(applied && !isDiscountCode(applied)); // free Squire code
  const discount = isDiscountCode(applied) && applied.quantity === quantity ? applied : null;
  const afterCode = codeApplied ? 0 : discount ? discount.totalUsd : chosen ? totalUsd(chosen.fee, quantity) : 0;
  // Points come off after the code, capped at 50% (the server clamps the same way and its quote wins).
  const pp = previewPoints(afterCode, points.balance, points.show && points.on && !codeApplied && !done);
  const quoteFits = buy.quote && Boolean(buy.quote.pointsUsed) === pp.pointsUsed > 0 ? quoted : undefined;
  const fee = codeApplied ? 0 : quoteFits ?? pp.totalUsd;
  const [pulse, setPulse] = useState(0);
  const lockQty = done || buy.busy || codeApplied || code.busy;
  const lockAll = done || buy.busy || code.busy;
  const can = Boolean(chosen) && agree && signedIn && !buy.busy && !done && !code.busy;
  const confirming = showConfirmingSpinner(buy.step, done, revealed);
  const { health, paySigner } = useSession();
  const privy = usePrivyState();
  const { connection } = useConnection();
  const feeCovered = sponsorMode({ signer: paySigner, sponsor: health?.checkoutFeeSponsor }) !== null;
  // The card buys real USDC on mainnet, so it is never offered on a devnet checkout. Privy runs it, so it needs a Privy sign-in.
  const showCard = Boolean(chosen) && !codeApplied && signedIn && privy.authenticated && (Boolean(mainnet) || health?.chain === "stub");
  const [cardBusy, setCardBusy] = useState(false);
  const [cardNote, setCardNote] = useState<string | null>(null);
  const cardAbort = useRef<AbortController | null>(null);

  async function payWithCard() {
    if (!address) return;
    setCardBusy(true);
    const ac = new AbortController();
    cardAbort.current = ac;
    try {
      await onPayCard(async (q, requote) => {
        if (health?.chain === "stub") {
          // Local test: open the real card window in test mode, then finish with the stub's simulated payment.
          if (CARD_SANDBOX) {
            const card = cardFundAmountUsd(q.amountUsd);
            setCardNote("Test mode: use a test card. No money moves.");
            await privy.fundWithCard(address, card.amountUsd.toFixed(2));
          }
          return q;
        }
        const mint = new PublicKey(q.mint);
        const owner = new PublicKey(address);
        const conn = isMainnet(q) ? mainnetConnection() : connection;
        const need = BigInt(q.amountBaseUnits);
        let have: bigint;
        try {
          have = await readUsdcBalance(conn, mint, owner);
        } catch {
          throw new Error("Could not check your USDC balance right now. Your card was not charged. Please try again.");
        }
        if (have < need) {
          await assertCanFinishCheckout(conn, { signer: paySigner, sponsor: health?.checkoutFeeSponsor });
          const card = cardFundAmountUsd(Number(need - have) / 10 ** q.decimals);
          setCardNote(cardFundNote(q.amountUsd, card.amountUsd, card.raisedToMinimum));
          journeyStep("card_window");
          try {
            await privy.fundWithCard(address, card.amountUsd.toFixed(2));
          } catch (e) {
            if (isFundingCancel(e) || ac.signal.aborted) throw new Error("Card payment cancelled.");
            throw e instanceof Error ? e : new Error("Card payment could not start.");
          }
          setCardNote("Waiting for USDC to arrive in your wallet...");
          await waitForUsdc(() => readUsdcBalance(conn, mint, owner), need, { signal: ac.signal });
          journeyStep("usdc_arrived");
        }
        setCardNote(null);
        return quoteExpired(q.expiresAt) ? requote() : q;
      });
    } finally {
      setCardNote(null);
      setCardBusy(false);
      cardAbort.current = null;
    }
  }

  return (
    <CheckoutTransition className="panel co" data-testid="pay-panel" confirmed={done} onReveal={() => setRevealed(true)}>
      {revealed && paid ? (
        <PayReceipt paid={paid} tierName={tierName ?? "Challenge"} knightName={knightName} chain={chain} mainnet={mainnet} />
      ) : (
        <>
          <div className="lbl">Step 2</div>
          <h3>{codeApplied ? "Pay with USDC" : "Pay"}</h3>
          <div className="wl">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <i className="chain" />
              <span className="mono" style={{ fontSize: 13 }}>{address ? shortAddr(address) : "Not connected"}</span>
            </div>
            {address ? <span className="mute" style={{ fontSize: 13 }}>{walletName}</span> : <WalletButton />}
          </div>
          {chosen ? (
            <>
              <label className="nm-field">
                <span className="lbl">Name your knight</span>
                <span className="nm-row">
                  <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} disabled={lockAll} data-testid="knight-name" />
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setName(randomKnightName())} disabled={lockAll} aria-label="Random name">Roll</button>
                </span>
              </label>
              <div className="line qty-line" data-testid="qty-line">
                <span>Accounts <span className="mute" style={{ fontSize: 12 }}>{codeApplied ? "(a code opens 1 account)" : `(max ${maxQty < MAX_PER_CHECKOUT ? `${maxQty} for you` : MAX_PER_CHECKOUT})`}</span></span>
                <span className="qty-step" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label="One fewer account" onClick={() => setQuantity(quantity - 1)} disabled={lockQty || quantity <= 1} data-testid="qty-minus">−</button>
                  <b className="mono" data-testid="qty-value" aria-live="polite" style={{ minWidth: 20, textAlign: "center" }}>{quantity}</b>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label="One more account" onClick={() => setQuantity(quantity + 1)} disabled={lockQty || quantity >= maxQty} data-testid="qty-plus">+</button>
                </span>
              </div>
              <div className="line"><span>{quantityLabel(`${chosen.name} Trial`, quantity)} · {usd(chosen.accountSize / 1000)}k</span><b data-testid="line-price">{codeApplied ? <><s className="mute" style={{ fontWeight: 400, marginRight: 6 }}>{usd(chosen.fee, 2)}</s>{usd(0, 2)}</> : usd(chosen.fee * quantity, 2)}</b></div>
              {pp.pointsUsed > 0 && <div className="line pts-line" data-testid="points-line"><span>Points <span className="mute">({formatPoints(pp.pointsUsed)})</span></span><b>-{usd(pp.pointsUsd, 2)}</b></div>}
              {discount && <div className="line" data-testid="discount-line"><span>Code <span className="mono">{discount.code}</span></span><b className="up">-{usd(discount.discountUsd, 2)}</b></div>}
              <div className="line"><span>Network fee</span><b data-testid="network-fee">{codeApplied ? "Network fee + knight rent in SOL" : feeCovered ? "Covered by Garuda" : "~$0.01 in SOL"}</b></div>
              <div className="line tot"><span style={{ alignSelf: "center" }}>Total</span><b data-testid="pay-total">{(codeApplied || discount || pp.pointsUsed > 0) && <s className="mute" style={{ fontSize: 14, fontWeight: 400, marginRight: 6 }} data-testid="list-struck">{usd(discount ? discount.listUsd : chosen.fee, 2)}</s>}{usd(fee, 2)} <span className="mute" style={{ fontSize: 14, fontWeight: 400 }}>{codeApplied ? "with code" : "USDC"}</span></b></div>
              <div className="line"><span>You receive</span><b>{quantity > 1 ? `${quantity} × ${usd(chosen.accountSize / 1000)}k challenge accounts` : `${usd(chosen.accountSize / 1000)}k challenge account`}</b></div>
              {points.show && !codeApplied && earnFor(fee) > 0 && <div className="line pts-line" data-testid="points-earn-line"><span>Points you earn</span><b>+{formatPoints(earnFor(fee))}</b></div>}
            </>
          ) : (
            <p className="mute" style={{ margin: "6px 0 18px" }}>Pick a trial above. Fees are paid in USDC; your challenge account opens once the payment confirms.</p>
          )}
          {code.show && chosen && (
            <CodeBox applied={applied} tier={code.tier} quantity={quantity} onApply={code.onApply} onRemove={code.onRemove} busy={code.busy} error={code.error} signedIn={signedIn} disabled={done || buy.busy} />
          )}
          {points.show && chosen && (
            <PointsBox balance={points.balance} on={points.on} used={pp.pointsUsed} pulse={pulse} disabled={lockAll}
              onToggle={(v) => { points.setOn(v); if (v) setPulse((n) => n + 1); }} earn={earnFor(fee)} />
          )}
          <label className="cb">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} data-testid="agree" />
            <u />
            <span>I accept the Terms and understand this is a simulated account.</span>
          </label>
          <div className="pay-actions">
            <button className={`btn btn-fire${confirming ? " is-confirming" : ""}`} style={{ width: "100%" }} disabled={!can || cardBusy} onClick={onPay} data-testid="pay-btn" aria-busy={confirming || undefined}>
              {confirming ? (<><ConfirmDots />{CONFIRMING_LABEL}</>) : code.busy ? code.busyText ?? "Claiming..." : buy.busy && !cardBusy ? STEP_TEXT[buy.step] : done ? (paid?.code ? "Claimed" : "Paid") : codeApplied ? "Claim free Squire" : chosen ? `Pay ${usd(fee, fee % 1 ? 2 : 0)} USDC` : "Choose a trial"}
            </button>
            {showCard && (
              <button type="button" className="btn btn-ghost" style={{ width: "100%" }} disabled={!can || cardBusy} onClick={() => void payWithCard()} data-testid="pay-card-btn">
                {cardBusy ? "Waiting for card payment..." : `Pay ${usd(fee, fee % 1 ? 2 : 0)} with card`}
              </button>
            )}
            {showCard && !cardBusy && <div className="mute note" style={{ marginTop: 8 }}>Card depends on your country and is not offered in some, including Ukraine. USDC works everywhere.</div>}
            {cardBusy && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => cardAbort.current?.abort()} data-testid="pay-card-cancel">
                Cancel
              </button>
            )}
          </div>
          {cardNote && <div className="mute note" style={{ marginTop: 10 }} data-testid="pay-card-note">{cardNote}</div>}
          {!codeApplied && !(done && paid?.code) && <PayNotes chain={chain} mainnet={mainnet} />}
          {!signedIn && <div className="mute note" style={{ marginTop: 10 }}>Sign in to {codeApplied ? "claim" : "pay"}.</div>}
          {buy.error && !codeApplied && <div className="dn note" style={{ marginTop: 10 }} role="alert" data-testid="pay-error">{buy.error}</div>}
        </>
      )}
    </CheckoutTransition>
  );
}

function Reveal({ tier, minted, rules, name, spec }: { tier: TierId | undefined; minted: { challengeId: string; tier: TierId; name: string; count: number } | null; rules: Rules; name: string; spec: TierSpec | undefined }) {
  const level = tier && tier !== "demo" ? lvl(tier) : 1;
  const shownTier = tier && tier !== "demo" ? tierTitle(tier) : "Squire";
  const t = tier && tier !== "demo" ? rules.tiers[tier] : undefined;
  const [copied, setCopied] = useState(false);
  const shown = minted ? minted.name : name;
  async function share() {
    try {
      await navigator.clipboard.writeText(`${shown} just woke up on Garuda: ${t?.name ?? ""} Trial knight.`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  }
  return (
    <div className="panel rv dots" data-testid="reveal">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div className="lbl">Step 3</div>
          <h2 className="pt" style={{ marginTop: 6 }}>{minted ? (minted.count > 1 ? `Your ${minted.count} knights awaken.` : "Your knight awakens.") : "Your knight awaits."}</h2>
        </div>
        <span className="slot-tag" style={{ position: "static" }}>{minted ? "REVEAL" : "PREVIEW"}</span>
      </div>
      <div className="rv-grid">
        <div className="portal">
          <KnightImg level={level} state={minted ? "victory" : "dormant"} fill alt="" />
          <div className="portal-shade" />
          <Spark size={28} style={{ position: "absolute", left: 16, top: 16, zIndex: 2 }} />
          <Spark size={18} color="#ffc24a" style={{ position: "absolute", right: 18, top: 28, zIndex: 2 }} />
        </div>
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div>
              <div className="mono dim" style={{ fontSize: 11 }}>{minted?.challengeId ? `#${minted.challengeId.slice(-6)}` : "UNMINTED"}</div>
              <div style={{ fontSize: 26, fontWeight: 600, letterSpacing: "-.04em" }} data-testid="reveal-name">{shown || "Sir Unnamed"}</div>
            </div>
            <span className="st active">{shownTier}</span>
          </div>
          <div className="traits">
            <div className="trait rare"><span>Tier</span><b>{shownTier}</b></div>
            <div className="trait"><span>Account</span><b>{(minted ? t : spec) ? usd((t ?? spec)!.accountSize) : "-"}</b></div>
            <div className="trait"><span>Rules</span><b>{pct(rules.common.profitTargetPct, 0)} / {pct(rules.common.dailyLossPct, 0)} / {pct(rules.common.maxDrawdownPct, 0)}</b></div>
            <div className="trait"><span>Status</span><b>{minted ? "Active" : "Waiting for payment"}</b></div>
          </div>
          <div className="rb">
            <button className="btn btn-ghost btn-sm" onClick={() => void share()} disabled={!minted}>{copied ? "Copied" : "Share"}</button>
            {minted && minted.count > 1 ? (
              <Link className="btn btn-fire btn-sm" style={{ flex: 1 }} to="/barracks" data-testid="enter-battle">See all {minted.count} in Barracks</Link>
            ) : minted && minted.challengeId ? (
              <Link className="btn btn-fire btn-sm" style={{ flex: 1 }} to={`/terminal/${minted.challengeId}`} data-testid="enter-battle">Enter battle</Link>
            ) : (
              <span className="btn btn-fire btn-sm" style={{ flex: 1, opacity: 0.4 }}>Enter battle</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

