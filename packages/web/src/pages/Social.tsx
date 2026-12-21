import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { errorText } from "../lib/api";
import { API_URL } from "../lib/config";
import { tierDisplayName } from "../lib/knight";
import { useSession } from "../lib/session";
import { ChartStyleToggle } from "../components/ChartStyleToggle";
import { JournalReview } from "../components/JournalReview";
import {
  ago,
  farcasterIntent,
  pctLabel,
  rLabel,
  rrLabel,
  shareText,
  sizeLabel,
  social,
  usd,
  xIntent,
  type AttachableLiveTrade,
  type AttachableTrade,
  type Author,
  type CardInput,
  type FeedTab,
  type LiveTradeCard,
  type Me,
  type Notice,
  type PayoutCard,
  type Post,
  type Profile,
  type SocialCard,
  type TradeCard,
  parseAttachParam,
  type AttachPrefill,
  AVATAR_ACCEPT,
  KNIGHT_AVATARS,
  squareAvatar,
} from "../lib/social";

/**
 * Garuda Social, Phase 1 (docs/prd/garuda-social.md). Light feed, dark profile, as in the concept mockup.
 * No Message button and no Copy trade in v1. Sharing opens X or Farcaster with the text filled in; Garuda never posts.
 */

const TABS: [FeedTab, string][] = [
  ["for-you", "For you"],
  ["following", "Following"],
  ["funded", "Funded"],
  ["challenges", "Challenges"],
];

function useMe() {
  const { signedIn } = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const reload = useCallback(() => {
    if (!signedIn) return setMe(null);
    social.me().then(setMe).catch(() => setMe(null));
  }, [signedIn]);
  useEffect(reload, [reload]);
  return { me, reload };
}

function SignInButton({ label = "Sign in" }: { label?: string }) {
  const s = useSession();
  return (
    <button className="so-btn so-btn-dark" onClick={() => (s.privyEnabled ? s.privyLogin() : void s.signIn())} disabled={s.signingIn}>
      {s.signingIn ? "Signing in…" : label}
    </button>
  );
}

const Avatar = ({ a, size = 32 }: { a: Pick<Author, "handle" | "displayName" | "avatarUrl">; size?: number }) => {
  const [broken, setBroken] = useState(false);
  const path = a.avatarUrl === null ? null : (a.avatarUrl ?? (a.handle ? `/social/avatars/${encodeURIComponent(a.handle)}` : null));
  const src = path && !broken ? `${API_URL}${path}` : null;
  return (
    <span className="so-avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden>
      {src ? <img src={src} alt="" onError={() => setBroken(true)} /> : (a.displayName ?? a.handle).slice(0, 1).toUpperCase()}
    </span>
  );
};

function AvatarPicker({ value, onChange }: { value: string | null; onChange: (next: string | null) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setErr(null);
    try {
      onChange(await squareAvatar(file));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not read that image");
    }
  };
  const pickKnight = async (src: string) => {
    setErr(null);
    try {
      onChange(await squareAvatar(src));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not read that image");
    }
  };
  return (
    <div className="so-avatar-pick" data-testid="avatar-picker">
      <label className="so-avatar-preview">
        {value ? <img src={value} alt="Profile photo preview" /> : <span>Photo</span>}
        <input type="file" accept={AVATAR_ACCEPT} data-testid="avatar-file" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      <div className="so-avatar-knights">
        {KNIGHT_AVATARS.map((src) => (
          <button key={src} type="button" className="so-avatar-knight" onClick={() => void pickKnight(src)} aria-label="Use knight avatar">
            <img src={src} alt="" />
          </button>
        ))}
      </div>
      {value && <button type="button" className="so-link" onClick={() => onChange(null)}>Remove photo</button>}
      {err && <div className="so-err">{err}</div>}
    </div>
  );
}

const Check = () => (
  <svg className="so-check" viewBox="0 0 16 16" width="14" height="14" aria-label="Has a Garuda account">
    <circle cx="8" cy="8" r="8" fill="currentColor" />
    <path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="var(--so-check-ink)" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function Name({ a }: { a: Author }) {
  return (
    <Link to={`/social/u/${a.handle}`} className="so-name">
      <b>{a.displayName ?? a.handle}</b>
      {a.verified && <Check />}
      <span className="so-handle">@{a.handle}</span>
    </Link>
  );
}

const px = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

function TradeCardView({ c }: { c: TradeCard }) {
  const up = c.pnlUsd >= 0;
  return (
    <div className="so-card so-trade" data-testid="trade-card">
      <div className="so-trade-icon" aria-hidden>{c.side === "long" ? "↑" : "↓"}</div>
      <div className="so-trade-main">
        <div className="so-trade-pair">
          {c.pair}-PERP · {c.side === "long" ? "Long" : "Short"}
        </div>
        <div className="so-mute">
          {px(c.size)} {c.pair} · {c.entry !== null ? `${px(c.entry)} → ` : ""}
          {px(c.exit)}
        </div>
        <div className="so-tags">
          <span className={`so-tag ${c.stage === "funded" ? "so-tag-fire" : ""}`}>{c.stageLabel} {sizeLabel(c.accountSize)}</span>
          <span className="so-tag" title={c.proof.kind === "venue" ? "Filled on the venue" : c.proof.note}>
            Verified by Garuda{c.proof.kind === "venue" ? " · venue fill" : ""}
          </span>
        </div>
      </div>
      <div className="so-trade-num">
        <div className={up ? "so-up" : "so-down"}>{usd(c.pnlUsd, true)}</div>
        <div className="so-fire">{rLabel(c.r)}</div>
      </div>
    </div>
  );
}

function LiveTradeCardView({ c }: { c: LiveTradeCard }) {
  const up = c.upnlUsd >= 0;
  const live = c.status === "live";
  return (
    <div className="so-card so-live" data-testid="live-trade-card" data-status={c.status}>
      <div className="so-live-top">
        <span className={`so-live-pill ${live ? "on" : ""}`}>{live ? "LIVE" : "CLOSED"}</span>
        <span className="so-live-pair">{c.symbol}-PERP</span>
        <span className="so-mute">{c.side === "long" ? "LONG" : "SHORT"} {c.leverage}x</span>
      </div>
      <div className="so-live-grid">
        <div><span className="so-mute">Entry</span><b>{px(c.entry)}</b></div>
        <div><span className="so-mute">{live ? "Mark" : "Last mark"}</span><b>{px(c.mark)}</b></div>
        <div><span className="so-mute">Size</span><b>{px(c.size)} · {usd(c.notional)}</b></div>
        <div>
          <span className="so-mute">{live ? "uPnL" : "Realized"}</span>
          <b className={up ? "so-up" : "so-down"}>{usd(c.upnlUsd, true)} · {c.roePct > 0 ? "+" : ""}{c.roePct.toFixed(2)}%</b>
        </div>
      </div>
      <div className="so-tags">
        <span className={`so-tag ${c.stage === "funded" ? "so-tag-fire" : ""}`}>{c.knight} · {c.tier} · {c.stageLabel}</span>
        <span className="so-tag">Verified by Garuda</span>
      </div>
    </div>
  );
}

function PayoutCardView({ c }: { c: PayoutCard }) {
  return (
    <div className="so-card so-payout" data-testid="payout-card">
      <div className="so-payout-head">
        <span>PAYOUT RECEIVED</span>
        <span>{new Date(c.paidAt).toLocaleDateString("en-US", { day: "numeric", month: "short" }).toUpperCase()}</span>
      </div>
      <div className="so-payout-amt">{usd(c.amountUsd)}</div>
      <div className="so-mute">
        {sizeLabel(c.accountSize)} account · Verified by Garuda
        {c.explorerUrl && (
          <>
            {" · "}
            <a href={c.explorerUrl} target="_blank" rel="noreferrer">transaction</a>
          </>
        )}
      </div>
    </div>
  );
}

const CardView = ({ c }: { c: SocialCard }) => (c.kind === "trade" ? <TradeCardView c={c} /> : c.kind === "live_trade" ? <LiveTradeCardView c={c} /> : <PayoutCardView c={c} />);

function ShareMenu({ post }: { post: Post }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = shareText(post);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(post.shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the link stays visible in the menu */
    }
  };
  return (
    <span className="so-share">
      <button className="so-act" onClick={() => setOpen((v) => !v)} aria-label="Share" aria-expanded={open}>
        <svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2v8M4.5 5.5L8 2l3.5 3.5M3 9v4h10V9" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <span className="so-share-menu" role="menu">
          <a role="menuitem" href={xIntent(text, post.shareUrl)} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>Share to X</a>
          <a role="menuitem" href={farcasterIntent(text, post.shareUrl)} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>Share to Farcaster</a>
          <button role="menuitem" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
        </span>
      )}
    </span>
  );
}

function PostItem({ post, onChange, onOpen }: { post: Post; onChange: (p: Post | null) => void; onOpen?: () => void }) {
  const { signedIn } = useSession();
  const [busy, setBusy] = useState(false);
  const toggle = async (kind: "like" | "repost" | "bookmark") => {
    if (!signedIn || !post.viewer || busy) return;
    const key = kind === "like" ? "liked" : kind === "repost" ? "reposted" : "bookmarked";
    const on = !post.viewer[key];
    setBusy(true);
    try {
      const r = await social.react(post.id, kind, on);
      onChange({ ...post, counts: r.counts, viewer: { ...post.viewer, [key]: on } });
    } catch {
      /* stays as it was */
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm("Delete this post?")) return;
    await social.remove(post.id);
    onChange(null);
  };
  const v = post.viewer;
  return (
    <article className="so-post" data-testid="post">
      {post.repostedBy && <div className="so-reposted">↻ @{post.repostedBy} reposted</div>}
      <div className="so-post-row">
        <Avatar a={post.author} />
        <div className="so-post-body">
          <div className="so-post-head">
            <Name a={post.author} />
            <span className="so-mute">· {ago(post.createdAt)}</span>
            {post.author.funded && <span className="so-funded-mini">Funded {sizeLabel(post.author.funded.accountSize)}</span>}
            {v?.mine && <button className="so-more" onClick={remove} aria-label="Delete post">Delete</button>}
          </div>
          {post.replyTo && <div className="so-mute so-replying">Replying to @{post.replyTo}</div>}
          {post.body && (
            <p className="so-text" onClick={onOpen} role={onOpen ? "link" : undefined}>
              {post.body}
            </p>
          )}
          {post.card && <CardView c={post.card} />}
          <div className="so-actions">
            <Link className="so-act" to={`/social/p/${post.id}`} aria-label="Replies">
              <svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round" /></svg>
              {post.counts.replies}
            </Link>
            <button className={`so-act ${v?.reposted ? "on" : ""}`} onClick={() => toggle("repost")} disabled={!v || v.mine} aria-label="Repost">
              <svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 6V4.5h8.5L10 3M13 10v1.5H4.5L6 13" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
              {post.counts.reposts}
            </button>
            <button className={`so-act ${v?.liked ? "on" : ""}`} onClick={() => toggle("like")} disabled={!v} aria-label="Like">
              <svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 13.5S2.5 10 2.5 6.2A2.7 2.7 0 0 1 8 4.8a2.7 2.7 0 0 1 5.5 1.4C13.5 10 8 13.5 8 13.5z" stroke="currentColor" strokeWidth="1.3" fill={v?.liked ? "currentColor" : "none"} /></svg>
              {post.counts.likes}
            </button>
            <span className="so-act so-views" aria-label="Views">
              <svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 13V9M6.5 13V6M10 13V8M13.5 13V3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
              {post.counts.views}
            </span>
            <span className="so-act-right">
              <button className={`so-act ${v?.bookmarked ? "on" : ""}`} onClick={() => toggle("bookmark")} disabled={!v} aria-label="Bookmark">
                <svg viewBox="0 0 16 16" width="15" height="15"><path d="M4 2.5h8v11l-4-3-4 3z" stroke="currentColor" strokeWidth="1.3" fill={v?.bookmarked ? "currentColor" : "none"} strokeLinejoin="round" /></svg>
              </button>
              <ShareMenu post={post} />
            </span>
          </div>
        </div>
      </div>
    </article>
  );
}

function PostList({ items, setItems, empty }: { items: Post[]; setItems: (f: (p: Post[]) => Post[]) => void; empty: ReactNode }) {
  const navigate = useNavigate();
  const sent = useRef(new Set<string>());
  useEffect(() => {
    const fresh = items.map((p) => p.id).filter((id) => !sent.current.has(id)).slice(0, 50);
    if (fresh.length === 0) return;
    fresh.forEach((id) => sent.current.add(id));
    social.views(fresh).catch(() => {});
  }, [items]);
  if (items.length === 0) return <div className="so-empty">{empty}</div>;
  return (
    <>
      {items.map((p) => (
        <PostItem
          key={`${p.id}:${p.repostedBy ?? ""}`}
          post={p}
          onOpen={() => navigate(`/social/p/${p.id}`)}
          onChange={(np) => setItems((list) => (np ? list.map((x) => (x.id === np.id ? { ...np, repostedBy: x.repostedBy } : x)) : list.filter((x) => x.id !== p.id)))}
        />
      ))}
    </>
  );
}

function JoinCard({ onJoined }: { onJoined: () => void }) {
  const [handle, setHandle] = useState("");
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setErr(null);
    try {
      await social.join({ handle, displayName: name || null, ...(avatar ? { avatar } : {}) });
      onJoined();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <div className="so-join" data-testid="join">
      <b>Join Garuda Social</b>
      <p className="so-mute">Pick a handle to post. Your profile shows stats from your paid Garuda accounts (win rate, avg RR, challenges passed, funded accounts, real payouts). Your wallet is never shown.</p>
      <AvatarPicker value={avatar} onChange={setAvatar} />
      <div className="so-join-row">
        <input placeholder="handle" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} maxLength={20} />
        <input placeholder="Display name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        <button className="so-btn so-btn-dark" onClick={submit} disabled={handle.length < 2}>Join</button>
      </div>
      {err && <div className="so-err">{err}</div>}
    </div>
  );
}

function Composer({ me, onPosted, parentId, placeholder = "Share a trade or a thought", prefill, recap, onPrefillDone }: { me: Me; onPosted: (p: Post) => void; parentId?: string; placeholder?: string; prefill?: AttachPrefill | null; recap?: string | null; onPrefillDone?: () => void }) {
  const [body, setBody] = useState(recap ?? "");
  useEffect(() => {
    if (recap) setBody(recap);
  }, [recap]);
  const [card, setCard] = useState<{ input: CardInput; view: SocialCard } | null>(null);
  const [picking, setPicking] = useState(false);
  const [options, setOptions] = useState<{ trades: AttachableTrade[]; liveTrades: AttachableLiveTrade[]; payouts: PayoutCard[] } | null>(null);
  const [livePicking, setLivePicking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prefillNote, setPrefillNote] = useState<string | null>(null);
  // Prefill from /social?attach=trade:<accountId>:<id>. The card comes from the viewer's own attachable list (the same
  // eligibility and numbers the server uses), so an attach param can never attach someone else's trade or made-up numbers.
  useEffect(() => {
    if (!prefill) return;
    let live = true;
    social
      .attachable()
      .then((opts) => {
        if (!live) return;
        setOptions(opts);
        const t = opts.trades.find((x) => x.source.accountId === prefill.accountId && x.source.fillId === prefill.id);
        if (t) {
          const { source, ...view } = t;
          setCard({ input: { kind: "trade", accountId: source.accountId, id: source.fillId }, view });
        } else setPrefillNote("That trade can't be shared. Pick one of your closed trades instead.");
      })
      .catch((e) => live && setPrefillNote(errorText(e)));
    return () => {
      live = false;
    };
  }, [prefill]);
  const openPicker = async () => {
    setLivePicking(false);
    setPicking((v) => !v);
    if (!options) social.attachable().then(setOptions).catch((e) => setErr(errorText(e)));
  };
  const openLivePicker = async () => {
    setPicking(false);
    setLivePicking((v) => !v);
    if (!options) social.attachable().then(setOptions).catch((e) => setErr(errorText(e)));
  };
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const p = await social.create(body, card?.input, parentId);
      setBody("");
      setCard(null);
      setPicking(false);
      setLivePicking(false);
      if (prefill) onPrefillDone?.();
      onPosted(p);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="so-composer" data-testid="composer">
      <Avatar a={{ handle: me.handle ?? "?", displayName: me.displayName, avatarUrl: me.avatarUrl }} />
      <div className="so-composer-main">
        <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={placeholder} maxLength={500} rows={2} />
        {card && (
          <div className="so-attached">
            <CardView c={card.view} />
            <button className="so-link" onClick={() => { setCard(null); if (prefill) onPrefillDone?.(); }}>Remove card</button>
          </div>
        )}
        {livePicking && (
          <div className="so-picker" data-testid="live-trade-picker">
            {!options && <div className="so-mute">Loading your open positions…</div>}
            {options && (options.liveTrades?.length ?? 0) === 0 && <div className="so-mute">No open positions on your paid accounts.</div>}
            {options?.liveTrades?.map((t) => {
              const { source, ...view } = t;
              return (
                <button key={`${source.challengeId}:${source.symbol}`} className="so-pick" data-testid="live-trade-option" onClick={() => (setCard({ input: { kind: "live_trade", challengeId: source.challengeId, symbol: source.symbol }, view }), setLivePicking(false))}>
                  {t.symbol} {t.side.toUpperCase()} {t.leverage}x · {px(t.size)} · entry {px(t.entry)} · {usd(t.upnlUsd, true)}
                </button>
              );
            })}
          </div>
        )}
        {picking && (
          <div className="so-picker">
            {!options && <div className="so-mute">Loading your trades…</div>}
            {options && options.trades.length === 0 && options.payouts.length === 0 && <div className="so-mute">No closed trades or paid payouts on your paid accounts yet.</div>}
            {options?.payouts.map((p) => (
              <button key={p.id} className="so-pick" onClick={() => (setCard({ input: { kind: "payout", id: p.id }, view: p }), setPicking(false))}>
                Payout {usd(p.amountUsd)} · {sizeLabel(p.accountSize)}
              </button>
            ))}
            {options?.trades.map((t) => {
              const { source, ...view } = t;
              return (
                <button key={`${source.accountId}:${source.fillId}`} className="so-pick" onClick={() => (setCard({ input: { kind: "trade", accountId: source.accountId, id: source.fillId }, view }), setPicking(false))}>
                  {t.pair} {t.side} · {usd(t.pnlUsd, true)} · {rLabel(t.r)} · {t.stageLabel} {sizeLabel(t.accountSize)}
                </button>
              );
            })}
          </div>
        )}
        <div className="so-composer-bar">
          {!parentId && <button className="so-link" onClick={openPicker}>{picking ? "Close" : "Attach a trade"}</button>}
          {!parentId && <button className="so-link" data-testid="attach-live-trade" onClick={openLivePicker}>{livePicking ? "Close" : "Attach live trade"}</button>}
          <span className="so-mute">{body.length}/500</span>
          <button className="so-btn so-btn-dark" onClick={submit} disabled={busy || (!body.trim() && !card)}>{parentId ? "Reply" : "Post"}</button>
        </div>
        {prefillNote && <div className="so-err" data-testid="prefill-note">{prefillNote}</div>}
        {err && <div className="so-err">{err}</div>}
      </div>
    </div>
  );
}

const PROFILE_ICON = (
  <svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="7" r="3.5" stroke="currentColor" strokeWidth="1.8" fill="none" /><path d="M3.5 17c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg>
);

function BottomNav({ me }: { me: Me | null }) {
  return (
    <nav className="so-bottom" aria-label="Social">
      <NavLink to="/social" end aria-label="Feed">
        <svg viewBox="0 0 20 20" width="20" height="20"><path d="M3 9l7-6 7 6v8h-5v-5H8v5H3z" fill="currentColor" /></svg>
      </NavLink>
      <NavLink to="/social/search" aria-label="Search">
        <svg viewBox="0 0 20 20" width="20" height="20"><circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.8" fill="none" /><path d="M13 13l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      </NavLink>
      {me?.handle ? (
        <NavLink to={`/social/u/${me.handle}`} aria-label="Profile">{PROFILE_ICON}</NavLink>
      ) : (
        <span className="so-nav-off" aria-label="Profile (join Social first)">{PROFILE_ICON}</span>
      )}
      <NavLink to="/social/notifications" aria-label="Notifications" className="so-bell">
        <svg viewBox="0 0 20 20" width="20" height="20"><path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13zM8 17.5h4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinejoin="round" strokeLinecap="round" /></svg>
        {me && me.unread > 0 && <i>{me.unread > 9 ? "9+" : me.unread}</i>}
      </NavLink>
    </nav>
  );
}

// ---------------------------------------------------------------- responsive shell (desktop three columns, tablet two, phone one)

const RAIL_ICON = {
  home: <svg viewBox="0 0 20 20" width="22" height="22"><path d="M3 9l7-6 7 6v8h-5v-5H8v5H3z" fill="currentColor" /></svg>,
  search: <svg viewBox="0 0 20 20" width="22" height="22"><circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.8" fill="none" /><path d="M13 13l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>,
  bell: <svg viewBox="0 0 20 20" width="22" height="22"><path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13zM8 17.5h4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinejoin="round" strokeLinecap="round" /></svg>,
};

function SideNav({ me }: { me: Me | null }) {
  const { signedIn } = useSession();
  const { pathname } = useLocation();
  const profileTo = me?.handle ? `/social/u/${me.handle}` : null;
  const cls = ({ isActive }: { isActive: boolean }) => `so-side-link${isActive ? " on" : ""}`;
  return (
    <aside className="so-side" aria-label="Social navigation" data-testid="social-sidenav">
      <div className="so-side-brand">Garuda Social</div>
      <NavLink to="/social" end className={cls}>{RAIL_ICON.home}<span>Home</span></NavLink>
      <NavLink to="/social/search" className={cls}>{RAIL_ICON.search}<span>Search</span></NavLink>
      <NavLink to="/social/notifications" className={cls}>
        <span className="so-side-ico">{RAIL_ICON.bell}{me && me.unread > 0 && <i>{me.unread > 9 ? "9+" : me.unread}</i>}</span>
        <span>Notifications</span>
      </NavLink>
      {profileTo ? (
        <NavLink to={profileTo} className={cls}>{PROFILE_ICON}<span>Profile</span></NavLink>
      ) : (
        <span className="so-side-link so-side-disabled">{PROFILE_ICON}<span>Profile</span></span>
      )}
      <Link to="/social?compose=1" className="so-side-post" data-testid="side-post">Post</Link>
      {!signedIn && <div className="so-side-signin"><SignInButton /></div>}
      {signedIn && me && !me.joined && pathname !== "/social" && <Link to="/social" className="so-side-join">Pick a handle to post</Link>}
    </aside>
  );
}

interface RailData {
  traders: Author[];
  payouts: { post: Post; card: PayoutCard }[];
}

/** Right rail: search, traders seen in the For you feed, and payout cards shared in the feed. All from the API; empty means empty. */
function useRailData(): RailData {
  const [data, setData] = useState<RailData>({ traders: [], payouts: [] });
  useEffect(() => {
    let live = true;
    Promise.all([social.feed("for-you"), social.feed("funded").catch(() => ({ items: [] as Post[], nextCursor: null }))])
      .then(([fy, fu]) => {
        if (!live) return;
        const traders: Author[] = [];
        for (const p of fy.items) if (!traders.some((t) => t.handle === p.author.handle)) traders.push(p.author);
        const payouts: RailData["payouts"] = [];
        for (const p of [...fu.items, ...fy.items]) {
          if (p.card?.kind === "payout" && !payouts.some((x) => x.card.id === (p.card as PayoutCard).id)) payouts.push({ post: p, card: p.card });
        }
        setData({ traders: traders.slice(0, 5), payouts: payouts.slice(0, 4) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return data;
}

function RightRail({ me }: { me: Me | null }) {
  const navigate = useNavigate();
  const { traders, payouts } = useRailData();
  const [term, setTerm] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate(term.trim() ? `/social/search?q=${encodeURIComponent(term.trim())}` : "/social/search");
  };
  const people = traders.filter((t) => t.handle !== me?.handle);
  return (
    <aside className="so-rail" aria-label="Discover" data-testid="social-rail">
      <form className="so-rail-search" onSubmit={submit} role="search">
        <input placeholder="Search handles" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Search handles" />
      </form>
      <section className="so-rail-card">
        <h2>Traders in the feed</h2>
        {people.length === 0 ? (
          <p className="so-mute">No traders posting yet.</p>
        ) : (
          people.map((a) => (
            <Link key={a.handle} to={`/social/u/${a.handle}`} className="so-rail-row">
              <Avatar a={a} size={34} />
              <span className="so-rail-who">
                <span className="so-name"><b>{a.displayName ?? a.handle}</b>{a.verified && <Check />}</span>
                <span className="so-handle">@{a.handle}</span>
              </span>
              {a.funded && <span className="so-funded-mini">Funded {sizeLabel(a.funded.accountSize)}</span>}
            </Link>
          ))
        )}
      </section>
      {payouts.length > 0 && (
        <section className="so-rail-card">
          <h2>Payouts shared</h2>
          {payouts.map(({ post, card }) => (
            <Link key={post.id} to={`/social/p/${post.id}`} className="so-rail-row">
              <Avatar a={post.author} size={34} />
              <span className="so-rail-who">
                <span className="so-name"><b>{post.author.displayName ?? post.author.handle}</b></span>
                <span className="so-handle">@{post.author.handle}</span>
              </span>
              <span className="so-rail-amt">{usd(card.amountUsd)}</span>
            </Link>
          ))}
        </section>
      )}
    </aside>
  );
}

function SocialShell({ theme, me, children, testId }: { theme: "light" | "dark"; me: Me | null; children: ReactNode; testId?: string }) {
  return (
    <div className={`so-root so-${theme}`} data-testid={testId}>
      <div className="so-layout">
        <SideNav me={me} />
        <div className="so-col">{children}</div>
        <RightRail me={me} />
      </div>
      <BottomNav me={me} />
    </div>
  );
}

// ---------------------------------------------------------------- pages

export function SocialFeed() {
  const { signedIn } = useSession();
  const { me, reload } = useMe();
  const [params, setParams] = useSearchParams();
  const rawAttach = params.get("attach");
  const recap = params.get("recap");
  // Left-nav "Post" links to /social?compose=1: focus the composer.
  const wantCompose = params.get("compose") === "1";
  useEffect(() => {
    if (!wantCompose) return;
    const t = document.querySelector<HTMLTextAreaElement>("[data-testid=composer] textarea");
    if (t) {
      t.focus();
      t.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [wantCompose, me?.joined]);
  const prefill = useMemo(() => parseAttachParam(rawAttach), [rawAttach]);
  const clearPrefill = () => setParams((p) => { const n = new URLSearchParams(p); n.delete("attach"); n.delete("recap"); return n; }, { replace: true });
  const [tab, setTab] = useState<FeedTab>("for-you");
  const [items, setItems] = useState<Post[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "error" | "signin">("loading");
  const load = useCallback(async (t: FeedTab) => {
    if (t === "following" && !signedIn) return setState("signin");
    setState("loading");
    try {
      const page = await social.feed(t);
      setItems(page.items);
      setNext(page.nextCursor);
      setState("ok");
    } catch {
      setState("error");
    }
  }, [signedIn]);
  useEffect(() => void load(tab), [tab, load]);
  const liveOpen = items.some((p) => p.card?.kind === "live_trade" && p.card.status === "live");
  useEffect(() => {
    if (!liveOpen || state !== "ok") return;
    const t = window.setInterval(() => {
      social.feed(tab).then((page) => {
        const fresh = new Map(page.items.map((p) => [p.id, p]));
        setItems((prev) => prev.map((p) => fresh.get(p.id) ?? p));
      }).catch(() => {});
    }, 4000);
    return () => window.clearInterval(t);
  }, [liveOpen, state, tab]);
  const more = async () => {
    if (!next) return;
    const page = await social.feed(tab, next);
    setItems((x) => [...x, ...page.items]);
    setNext(page.nextCursor);
  };
  return (
    <SocialShell theme="light" me={me} testId="social-feed">
        <header className="so-top">
          <span className="so-brand"><span className="so-brand-narrow">Garuda Social</span><span className="so-brand-wide">Home</span></span>
          <span className="so-top-right">
            <Link to="/social/search" aria-label="Search" className="so-icon">⌕</Link>
            {!signedIn && <SignInButton />}
          </span>
        </header>
        <div className="so-tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        {signedIn && me && !me.joined && <JoinCard onJoined={reload} />}
        {signedIn && me?.joined && <Composer me={me} prefill={prefill} recap={recap} onPrefillDone={clearPrefill} onPosted={(p) => setItems((x) => [p, ...x])} />}
        {prefill && !(signedIn && me?.joined) && (
          <div className="so-prefill-hint so-mute" data-testid="prefill-hint">
            Your trade will be attached once you {signedIn ? "pick a handle and join" : "sign in"}.
          </div>
        )}
        {rawAttach && !prefill && <div className="so-prefill-hint so-err">That share link is not valid.</div>}
        {state === "loading" && <div className="so-empty">Loading…</div>}
        {state === "error" && <div className="so-empty">The feed did not load. <button className="so-link" onClick={() => load(tab)}>Retry</button></div>}
        {state === "signin" && <div className="so-empty">Sign in to see people you follow. <SignInButton /></div>}
        {state === "ok" && (
          <PostList
            items={items}
            setItems={setItems}
            empty={tab === "following" ? "Follow traders to fill this tab." : tab === "funded" ? "No funded trades shared yet." : tab === "challenges" ? "No challenge trades shared yet." : "No posts yet. Be the first."}
          />
        )}
        {state === "ok" && next && <button className="so-more-btn" onClick={more}>Load more</button>}
    </SocialShell>
  );
}

type ProfileTab = "posts" | "trades" | "payouts" | "journal";

export function SocialProfile() {
  const { handle = "" } = useParams();
  const { signedIn } = useSession();
  const { me } = useMe();
  const [p, setP] = useState<Profile | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<ProfileTab>("posts");
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [trades, setTrades] = useState<TradeCard[] | null>(null);
  const [payouts, setPayouts] = useState<PayoutCard[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftAvatar, setDraftAvatar] = useState<string | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);
  useEffect(() => {
    setP(null);
    setMissing(false);
    setPosts(null);
    setTrades(null);
    setPayouts(null);
    social.profile(handle).then(setP).catch(() => setMissing(true));
    social.profilePosts(handle).then((r) => setPosts(r.items)).catch(() => setPosts([]));
  }, [handle, signedIn]);
  const liveOpen = Boolean(posts?.some((p) => p.card?.kind === "live_trade" && p.card.status === "live"));
  useEffect(() => {
    if (!liveOpen) return;
    const t = window.setInterval(() => {
      social.profilePosts(handle).then((r) => setPosts(r.items)).catch(() => {});
    }, 4000);
    return () => window.clearInterval(t);
  }, [liveOpen, handle]);
  useEffect(() => {
    if (tab === "trades" && trades === null) social.profileTrades(handle).then((r) => setTrades(r.items)).catch(() => setTrades([]));
    if (tab === "payouts" && payouts === null) social.profilePayouts(handle).then((r) => setPayouts(r.items)).catch(() => setPayouts([]));
  }, [tab, handle, trades, payouts]);
  const follow = async () => {
    if (!p?.viewer) return;
    const on = !p.viewer.following;
    const r = await social.follow(p.handle, on);
    setP({ ...p, viewer: { ...p.viewer, following: r.following }, counts: { ...p.counts, followers: r.counts.followers } });
  };
  if (missing) {
    return (
      <SocialShell theme="dark" me={me}><div className="so-empty">No trader called @{handle}.</div></SocialShell>
    );
  }
  const s = p?.stats;
  return (
    <SocialShell theme="dark" me={me} testId="social-profile">
        <div className="so-cover" aria-hidden />
        {p && s && (
          <section className="so-profile">
            <div className="so-profile-top">
              {p.viewer?.self ? (
                <button type="button" className="so-avatar-edit" data-testid="edit-avatar" onClick={() => { setDraftAvatar(p.avatarUrl ? `${API_URL}${p.avatarUrl}` : null); setEditing(true); }} aria-label="Edit profile photo">
                  <Avatar a={p} size={72} />
                </button>
              ) : (
                <Avatar a={p} size={72} />
              )}
              <div className="so-profile-btns">
                {p.viewer?.self && <button className="so-btn so-btn-ghost" data-testid="edit-profile" onClick={() => { setDraftAvatar(p.avatarUrl ? `${API_URL}${p.avatarUrl}` : null); setEditing(true); }}>Edit profile</button>}
                {p.viewer && !p.viewer.self && (
                  <button className={`so-btn ${p.viewer.following ? "so-btn-ghost" : "so-btn-light"}`} onClick={follow} data-testid="follow">
                    {p.viewer.following ? "Following" : "Follow"}
                  </button>
                )}
                {!p.viewer && <SignInButton label="Follow" />}
              </div>
            </div>
            {editing && p.viewer?.self && (
              <div className="so-edit" data-testid="profile-edit">
                <AvatarPicker value={draftAvatar} onChange={setDraftAvatar} />
                <div className="so-join-row">
                  <button className="so-btn so-btn-light" data-testid="save-avatar" onClick={() => {
                    setEditErr(null);
                    const avatar = draftAvatar === null ? null : draftAvatar.startsWith("data:") ? draftAvatar : undefined;
                    social.join(avatar === undefined ? {} : { avatar }).then(() => Promise.all([social.profile(handle), social.profilePosts(handle)])).then(([next, page]) => { setP(next); setPosts(page.items); setEditing(false); }).catch((e) => setEditErr(errorText(e)));
                  }}>Save photo</button>
                  <button className="so-btn so-btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
                </div>
                {editErr && <div className="so-err">{editErr}</div>}
              </div>
            )}
            <h1 className="so-profile-name">
              {p.displayName ?? p.handle} {p.verified && <Check />}
              {p.funded && <span className="so-funded">● Funded {sizeLabel(p.funded.accountSize)}</span>}
            </h1>
            <div className="so-mute">@{p.handle}</div>
            {p.bio && <p className="so-bio">{p.bio}</p>}
            <div className="so-statline" data-testid="stats">
              <span><b>{s.activeChallenges ?? 0}</b> {(s.activeChallenges ?? 0) === 1 ? "active challenge" : "active challenges"}</span>
              <span><b>{s.fundedAccounts}</b> {s.fundedAccounts === 1 ? "funded account" : "funded accounts"}</span>
              <span><b>{pctLabel(s.winRate)}</b> win rate</span>
            </div>
            <div className="so-statline">
              <span><b>{s.equityUsd != null ? usd(s.equityUsd) : "—"}</b> live equity</span>
              <span><b>{s.bestReturnPct == null ? "—" : `${s.bestReturnPct > 0 ? "+" : ""}${s.bestReturnPct.toFixed(2)}%`}</b> best return</span>
              <span><b>{rrLabel(s.avgR)}</b> avg RR</span>
            </div>
            <div className="so-statline">
              <span><b>{s.payouts ? usd(s.payouts.totalUsd) : "No payouts yet"}</b>{s.payouts ? " total payouts" : ""}</span>
              <span><b>{s.challengesPassed}</b> challenges passed</span>
              <span><b>{s.fills ?? s.closedTrades}</b> fills</span>
            </div>
            {(s.rows?.length ?? 0) > 0 && (
              <div className="so-accounts" data-testid="profile-accounts">
                {s.rows!.map((a, i) => (
                  <div className="so-account" key={`${a.knight}:${a.tier}:${a.stage}:${i}`} data-testid="profile-account" data-stage={a.stage}>
                    <div>
                      <b>{a.knight}</b>
                      <span className="so-mute"> · {tierDisplayName(a.tier)}</span>
                    </div>
                    <div className="so-account-meta">
                      <span className={`so-tag ${a.stage === "funded" ? "so-tag-fire" : ""}`}>{a.stageLabel}</span>
                      <span className="so-tag">{a.status}</span>
                      <span>{sizeLabel(a.size)}</span>
                      <span>{usd(a.equity)}</span>
                      <span className={a.pnlUsd >= 0 ? "so-up" : "so-down"}>{usd(a.pnlUsd, true)} · {a.returnPct > 0 ? "+" : ""}{a.returnPct.toFixed(2)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="so-statline so-mute">
              <span><b>{p.counts.following}</b> Following</span>
              <span><b>{p.counts.followers}</b> Followers</span>
              {p.joinedAt && <span>Joined {new Date(p.joinedAt).toLocaleDateString("en-US", { month: "short", year: "numeric" })}</span>}
            </div>
            <div className="so-scope so-mute">
              {s.scope === "all" ? "Stats from all paid Garuda accounts." : "Stats from publicly listed Garuda accounts."} {s.closedTrades} closed trades{s.ratedTrades < s.closedTrades ? `, ${s.ratedTrades} with a stop (avg RR uses these)` : ""}.
            </div>
            {p.viewer?.self && (
              <section className="so-settings" data-testid="profile-settings">
                <h2>Profile settings</h2>
                <div className="so-settings-row">
                  <span>Chart style</span>
                  <ChartStyleToggle compact />
                </div>
              </section>
            )}
          </section>
        )}
        <div className="so-tabs so-tabs-dark" role="tablist">
          {((p?.viewer?.self ? ["posts", "trades", "payouts", "journal"] : ["posts", "trades", "payouts"]) as ProfileTab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)} data-testid={t === "journal" ? "journal-profile-tab" : undefined}>
              {t[0]!.toUpperCase() + t.slice(1)}
              {t === "journal" && <span className="jnl-lock" title="Only you can see this journal">Private</span>}
            </button>
          ))}
        </div>
        {tab === "posts" && (posts === null ? <div className="so-empty">Loading…</div> : <PostList items={posts} setItems={(f) => setPosts((x) => f(x ?? []))} empty="No posts yet." />)}
        {tab === "trades" && (trades === null ? <div className="so-empty">Loading…</div> : trades.length === 0 ? <div className="so-empty">No closed trades to show.</div> : <div className="so-cards">{trades.map((t) => <TradeCardView key={`${t.accountId ?? ""}:${t.id}:${t.ts}`} c={t} />)}</div>)}
        {tab === "payouts" && (payouts === null ? <div className="so-empty">Loading…</div> : payouts.length === 0 ? <div className="so-empty" data-testid="payouts-empty">No payouts yet. Paid payouts show here once they settle.</div> : <div className="so-cards">{payouts.map((c) => <PayoutCardView key={c.id} c={c} />)}</div>)}
        {tab === "journal" && p?.viewer?.self && <JournalReview />}
        {tab === "journal" && p && !p.viewer?.self && <div className="so-empty">This journal is private.</div>}
    </SocialShell>
  );
}

export function SocialPost() {
  const { id = "" } = useParams();
  const { me } = useMe();
  const navigate = useNavigate();
  const [data, setData] = useState<{ post: Post; replies: Post[]; parent: Post | null } | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setData(null);
    setGone(false);
    social.post(id).then(setData).catch(() => setGone(true));
  }, [id]);
  const liveOpen = data?.post.card?.kind === "live_trade" && data.post.card.status === "live";
  useEffect(() => {
    if (!liveOpen) return;
    const t = window.setInterval(() => {
      social.post(id).then(setData).catch(() => {});
    }, 4000);
    return () => window.clearInterval(t);
  }, [liveOpen, id]);
  return (
    <SocialShell theme="light" me={me}>
        <header className="so-top">
          <button className="so-link" onClick={() => navigate(-1)}>← Back</button>
          <span className="so-brand">Post</span>
          <span />
        </header>
        {gone && <div className="so-empty">This post is gone.</div>}
        {data && (
          <>
            {data.parent && <PostList items={[data.parent]} setItems={() => {}} empty="" />}
            <PostList items={[data.post]} setItems={(f) => setData((d) => (d ? { ...d, post: f([d.post])[0] ?? d.post } : d))} empty="" />
            {me?.joined && <Composer me={me} parentId={data.post.id} placeholder={`Reply to @${data.post.author.handle}`} onPosted={(p) => setData((d) => (d ? { ...d, replies: [...d.replies, p] } : d))} />}
            <PostList items={data.replies} setItems={(f) => setData((d) => (d ? { ...d, replies: f(d.replies) } : d))} empty="No replies yet." />
          </>
        )}
    </SocialShell>
  );
}

const NOTICE_TEXT: Record<Notice["kind"], string> = { follow: "followed you", like: "liked your post", reply: "replied to your post", repost: "reposted your post", mention: "mentioned you" };

export function SocialNotifications() {
  const { signedIn } = useSession();
  const { me, reload } = useMe();
  const [items, setItems] = useState<Notice[] | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    social.notifications().then((r) => {
      setItems(r.items);
      if (r.unread > 0) social.readAll().then(reload).catch(() => {});
    }).catch(() => setItems([]));
  }, [signedIn, reload]);
  return (
    <SocialShell theme="light" me={me}>
        <header className="so-top"><span className="so-brand">Notifications</span><span /></header>
        {!signedIn && <div className="so-empty">Sign in to see notifications. <SignInButton /></div>}
        {signedIn && items === null && <div className="so-empty">Loading…</div>}
        {items && items.length === 0 && <div className="so-empty">Nothing yet.</div>}
        {items?.map((n) => (
          <Link key={n.id} className={`so-notice ${n.read ? "" : "unread"}`} to={n.postId ? `/social/p/${n.postId}` : `/social/u/${n.actor}`}>
            <Avatar a={{ handle: n.actor, displayName: null }} size={28} />
            <span><b>@{n.actor}</b> {NOTICE_TEXT[n.kind]}</span>
            <span className="so-mute">{ago(n.createdAt)}</span>
          </Link>
        ))}
    </SocialShell>
  );
}

export function SocialSearch() {
  const { me } = useMe();
  const [params] = useSearchParams();
  const [term, setTerm] = useState(params.get("q") ?? "");
  const [items, setItems] = useState<Author[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (term.trim().length < 2) return setItems([]);
      social.search(term).then((r) => setItems(r.items)).catch(() => setItems([]));
    }, 250);
    return () => clearTimeout(t);
  }, [term]);
  return (
    <SocialShell theme="light" me={me}>
        <header className="so-top"><span className="so-brand">Search</span><span /></header>
        <input className="so-search" placeholder="Search handles" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus />
        {items.map((a) => (
          <Link key={a.handle} to={`/social/u/${a.handle}`} className="so-notice">
            <Avatar a={a} size={28} />
            <span className="so-name"><b>{a.displayName ?? a.handle}</b>{a.verified && <Check />}<span className="so-handle">@{a.handle}</span></span>
          </Link>
        ))}
    </SocialShell>
  );
}
