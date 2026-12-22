import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorText, setApiToken } from "./api";
import { POLL } from "./config";
import { closeDemoPosition, markDemo, placeDemoOrder, seedDemoAccounts } from "./demoEngine";
import type { ChallengeState, Health, PlaceOrderBody, PlaceOrderResult, Rules } from "./types";
import { usePoll } from "../hooks/usePoll";

const KEY = "garuda.mobile.session";

interface Stored {
  token: string | null;
  wallet: string | null;
  demoMode: boolean;
  challengeId: string | null;
  symbol: string;
}

const DEFAULTS: Stored = {
  token: null,
  wallet: null,
  demoMode: true,
  challengeId: "demo-local",
  symbol: "BTC",
};

export interface SessionValue {
  ready: boolean;
  demoMode: boolean;
  token: string | null;
  wallet: string | null;
  signedIn: boolean;
  symbol: string;
  challengeId: string | null;
  accounts: ChallengeState[];
  account: ChallengeState | undefined;
  health: Health | undefined;
  rules: Rules | undefined;
  offline: boolean;
  email: string | null;
  setDemoMode: (on: boolean) => void;
  setSymbol: (symbol: string) => void;
  setChallengeId: (id: string) => void;
  pasteSession: (raw: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshAccounts: () => Promise<void>;
  placeOrder: (body: PlaceOrderBody, mark: number) => Promise<PlaceOrderResult>;
  closePosition: (symbol: string, mark: number) => Promise<PlaceOrderResult>;
  cancelOrder: (orderId: string) => Promise<void>;
  markPrices: (marks: Record<string, number>) => void;
}

const Ctx = createContext<SessionValue | null>(null);

export const useSession = (): SessionValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
};

function parsePaste(raw: string): { token: string; wallet: string | null } {
  const text = raw.trim();
  if (!text) throw new Error("Paste a session token or JSON from the web app.");
  if (text.startsWith("{")) {
    const obj = JSON.parse(text) as { token?: string; wallet?: string };
    if (!obj.token) throw new Error("JSON needs a token field.");
    return { token: obj.token, wallet: obj.wallet ?? null };
  }
  return { token: text, wallet: null };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [stored, setStored] = useState<Stored>(DEFAULTS);
  const [demoAccounts, setDemoAccounts] = useState<ChallengeState[]>(() => seedDemoAccounts());
  const [liveAccounts, setLiveAccounts] = useState<ChallengeState[]>([]);
  const [email, setEmail] = useState<string | null>(null);

  const persist = useCallback(async (next: Stored) => {
    setStored(next);
    setApiToken(next.token ?? undefined);
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(KEY);
        if (raw) {
          const parsed = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Stored>) };
          setStored(parsed);
          setApiToken(parsed.token ?? undefined);
        }
      } catch {
        /* ignore */
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const healthPoll = usePoll(() => api.health(), 20_000, "health");
  const rulesPoll = usePoll(() => api.rules(), 600_000, "rules");

  const refreshAccounts = useCallback(async () => {
    if (stored.demoMode || !stored.token) return;
    try {
      const list = await api.challenges();
      setLiveAccounts(list);
      try {
        const mail = await api.accountEmail();
        setEmail(mail.email);
      } catch {
        setEmail(null);
      }
    } catch {
      /* keep last */
    }
  }, [stored.demoMode, stored.token]);

  useEffect(() => {
    if (stored.demoMode || !stored.token) return;
    const tick = () => {
      void refreshAccounts();
    };
    const start = setTimeout(tick, 0);
    const id = setInterval(tick, POLL.accountMs);
    return () => {
      clearTimeout(start);
      clearInterval(id);
    };
  }, [refreshAccounts, stored.demoMode, stored.token]);

  const accounts = stored.demoMode || !stored.token ? demoAccounts : liveAccounts;
  const account = accounts.find((a) => a.id === stored.challengeId) ?? accounts[0];

  const markPrices = useCallback((marks: Record<string, number>) => {
    setDemoAccounts((prev) => prev.map((a) => markDemo(a, marks)));
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      ready,
      demoMode: stored.demoMode,
      token: stored.token,
      wallet: stored.wallet,
      signedIn: Boolean(stored.token),
      symbol: stored.symbol,
      challengeId: account?.id ?? stored.challengeId,
      accounts,
      account,
      health: healthPoll.data,
      rules: rulesPoll.data,
      offline: Boolean(healthPoll.error) && !healthPoll.data,
      email,
      setDemoMode: (on) => {
        void persist({ ...stored, demoMode: on, challengeId: on ? "demo-local" : stored.challengeId });
      },
      setSymbol: (symbol) => {
        void persist({ ...stored, symbol });
      },
      setChallengeId: (id) => {
        void persist({ ...stored, challengeId: id });
      },
      pasteSession: async (raw) => {
        const parsed = parsePaste(raw);
        setApiToken(parsed.token);
        let wallet = parsed.wallet;
        try {
          const me = await api.me();
          wallet = me.wallet ?? wallet;
        } catch (e) {
          setApiToken(stored.token ?? undefined);
          throw new Error(errorText(e));
        }
        await persist({ ...stored, token: parsed.token, wallet, demoMode: false });
      },
      signOut: async () => {
        await persist({ ...stored, token: null, wallet: null, demoMode: true, challengeId: "demo-local" });
        setLiveAccounts([]);
        setEmail(null);
      },
      refreshAccounts,
      placeOrder: async (body, mark) => {
        if (stored.demoMode || !stored.token) {
          const current = demoAccounts.find((a) => a.id === (account?.id ?? stored.challengeId)) ?? demoAccounts[0]!;
          const res = placeDemoOrder(current, body, mark);
          if (res.accepted) setDemoAccounts((prev) => prev.map((a) => (a.id === current.id ? res.state : a)));
          return res;
        }
        if (!account) throw new Error("No account selected");
        if ((account.dailyLocked || account.risk.dailyLocked) && !body.reduceOnly) {
          return { accepted: false, reason: "Daily loss locked until 00:00 UTC", state: account };
        }
        const res = await api.placeOrder(account.id, body);
        if (res.state) setLiveAccounts((prev) => prev.map((a) => (a.id === res.state.id ? res.state : a)));
        return res;
      },
      closePosition: async (symbol, mark) => {
        if (stored.demoMode || !stored.token) {
          const current = demoAccounts.find((a) => a.id === (account?.id ?? stored.challengeId)) ?? demoAccounts[0]!;
          const res = closeDemoPosition(current, symbol, mark);
          if (res.accepted) setDemoAccounts((prev) => prev.map((a) => (a.id === current.id ? res.state : a)));
          return res;
        }
        if (!account) throw new Error("No account selected");
        const pos = account.positions.find((p) => p.symbol === symbol);
        if (!pos) throw new Error("No position");
        const res = await api.placeOrder(account.id, {
          symbol,
          side: pos.side === "long" ? "sell" : "buy",
          size: pos.size,
          type: "market",
          reduceOnly: true,
        });
        if (res.state) setLiveAccounts((prev) => prev.map((a) => (a.id === res.state.id ? res.state : a)));
        return res;
      },
      cancelOrder: async (orderId) => {
        if (stored.demoMode || !stored.token || !account) return;
        await api.cancelOrder(account.id, orderId);
        await refreshAccounts();
      },
      markPrices,
    }),
    [ready, stored, accounts, account, healthPoll.data, healthPoll.error, rulesPoll.data, email, persist, refreshAccounts, demoAccounts, markPrices],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
