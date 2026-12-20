import type { ChatMessageView, ParsedSpec, SandboxBacktest } from "./api";
import { titleFromPrompt } from "./strategyParse";

export interface LocalChat {
  id: string;
  title: string;
  updatedAt: number;
  createdAt: number;
  messages: ChatMessageView[];
  spec: ParsedSpec | null;
  result: SandboxBacktest | null;
}

const keyFor = (wallet: string | null) => `garuda.sandbox.chats.${wallet ?? "anon"}`;

export function loadLocalChats(wallet: string | null): LocalChat[] {
  try {
    const raw = localStorage.getItem(keyFor(wallet));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalChat[];
    return Array.isArray(parsed) ? parsed.sort((a, b) => b.updatedAt - a.updatedAt) : [];
  } catch {
    return [];
  }
}

export function saveLocalChats(wallet: string | null, chats: LocalChat[]) {
  localStorage.setItem(keyFor(wallet), JSON.stringify(chats.slice(0, 40)));
}

export function upsertLocalChat(wallet: string | null, chat: LocalChat) {
  const next = [chat, ...loadLocalChats(wallet).filter((c) => c.id !== chat.id)];
  saveLocalChats(wallet, next);
  return next;
}

export function renameLocalChat(wallet: string | null, id: string, title: string) {
  const next = loadLocalChats(wallet).map((c) => (c.id === id ? { ...c, title: titleFromPrompt(title) || c.title } : c));
  saveLocalChats(wallet, next);
  return next;
}

export function deleteLocalChat(wallet: string | null, id: string) {
  const next = loadLocalChats(wallet).filter((c) => c.id !== id);
  saveLocalChats(wallet, next);
  return next;
}
