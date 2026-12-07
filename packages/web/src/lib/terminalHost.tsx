import { createContext, useContext, type ReactNode } from "react";
import { api } from "./api";
import type { PlaceOrderResult } from "./types";

type OrderBody = Parameters<typeof api.placeOrder>[1];

export interface TerminalHostValue {
  /** True only on /m/desk. The main terminal leaves this false and keeps posting without source. */
  desk: boolean;
  placeOrder: (id: string, body: OrderBody) => Promise<PlaceOrderResult>;
}

const defaultHost: TerminalHostValue = {
  desk: false,
  placeOrder: (id, body) => api.placeOrder(id, body),
};

const Ctx = createContext<TerminalHostValue>(defaultHost);

export function TerminalHostProvider({ value, children }: { value: TerminalHostValue; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTerminalHost() {
  return useContext(Ctx);
}
