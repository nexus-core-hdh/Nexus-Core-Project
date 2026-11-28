// AI Chat V2 conversation history — BROWSER-LOCAL (Option A, approved): kept in this browser's
// localStorage, per signed-in user, never sent to or synced with the server. There is no database
// table for AI conversations; documents themselves stay on the server (owner-only) and a conversation
// only keeps references to them (id + name), never their contents.
//
//  - One key per user ("nexus-ai-chat-v2:<userId>"): another account on the same browser never sees
//    it. Without a signed-in user nothing is saved.
//  - At most MAX_CONVERSATIONS, newest first; the oldest are dropped (and `dropped` is reported).
//  - Every read/write is guarded: a full or unavailable storage never breaks the chat (`saveError`).
//  - Other tabs' changes arrive through the browser "storage" event.
import { getCurrentUser } from "@/lib/auth";
import type { AiFileInfo } from "./client";

export const MAX_CONVERSATIONS = 50;
const PREFIX = "nexus-ai-chat-v2:";
const TITLE_MAX = 200;

export interface StoredAttachment {
  key: string;
  name: string;
  status: "ready" | "error";
  info?: AiFileInfo;
  error?: string;
}

export interface StoredMessage {
  id: string;
  role: string;
  content: string;
  historyContent?: string;
  isError?: boolean;
  files?: StoredAttachment[];
}

export interface Conversation {
  id: string;
  /** Full title (shown truncated in the sidebar, in full on hover). */
  title: string;
  /** "auto" titles come from the first message; a "user" title (Rename) is never replaced. */
  titleSource: "auto" | "user";
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  /** The model this conversation uses (absent = the local self-hosted model, as before). */
  model?: { provider: string; model: string };
  /** External providers the user agreed to send this conversation to (once per conversation). */
  consents?: string[];
}

interface Snapshot {
  userId: string | null;
  conversations: Conversation[];
  /** Conversations dropped because of the MAX_CONVERSATIONS limit (this session). */
  dropped: number;
  saveError: string | null;
  /** Bumped by "New Chat" so the open chat screen resets even when the URL does not change. */
  newChatSeq: number;
  /** The conversation open in the chat screen (null = a new, not yet saved chat). */
  activeId: string | null;
}

const listeners = new Set<() => void>();
let snap: Snapshot = { userId: null, conversations: [], dropped: 0, saveError: null, newChatSeq: 0, activeId: null };
let loadedFor: string | null | undefined;
const SERVER_SNAPSHOT: Snapshot = Object.freeze({ userId: null, conversations: [], dropped: 0, saveError: null, newChatSeq: 0, activeId: null }) as Snapshot;

const userId = (): string | null => {
  const u: any = getCurrentUser();
  return u?.id ? String(u.id) : null;
};
const keyFor = (uid: string) => `${PREFIX}${uid}`;

function emit() {
  for (const l of listeners) l();
}

function readStored(uid: string): Conversation[] {
  try {
    const raw = localStorage.getItem(keyFor(uid));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages)) : [];
  } catch {
    return [];
  }
}

/** The current user's conversations (reloaded when the signed-in user changes). */
function current(): Snapshot {
  const uid = typeof window === "undefined" ? null : userId();
  if (uid !== loadedFor) {
    loadedFor = uid;
    snap = { ...snap, userId: uid, conversations: uid ? readStored(uid) : [], dropped: 0, saveError: null };
  }
  return snap;
}

function persist(conversations: Conversation[]) {
  const s = current();
  let list = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  let dropped = s.dropped;
  if (list.length > MAX_CONVERSATIONS) {
    dropped += list.length - MAX_CONVERSATIONS;
    list = list.slice(0, MAX_CONVERSATIONS);
  }
  let saveError: string | null = null;
  if (s.userId) {
    // Browser storage is small (about 5 MB); when full, drop the oldest conversations until it fits.
    for (;;) {
      try {
        localStorage.setItem(keyFor(s.userId), JSON.stringify(list));
        break;
      } catch {
        if (list.length <= 1) {
          saveError = "This conversation could not be saved in this browser (storage is full or unavailable).";
          break;
        }
        list = list.slice(0, -1);
        dropped++;
      }
    }
  }
  snap = { ...s, conversations: list, dropped, saveError };
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    const s = current();
    if (s.userId && e.key === keyFor(s.userId)) {
      snap = { ...s, conversations: readStored(s.userId) };
      emit();
    }
    if (e.key === "user") {
      loadedFor = undefined; // signed-in user changed in another tab
      current();
      emit();
    }
  });
}

export const conversationStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: (): Snapshot => current(),
  /** Server render / hydration: no history. Must return the SAME object every call (React caches by identity). */
  getServerSnapshot: (): Snapshot => SERVER_SNAPSHOT,
  /** True when conversations can be saved (a user is signed in). */
  canPersist: () => !!current().userId,
  get(id: string): Conversation | undefined {
    return current().conversations.find((c) => c.id === id);
  },
  /** Creates or replaces a conversation's messages (its title is set once, from the first message). */
  save(id: string, messages: StoredMessage[], autoTitle: string, meta: Pick<Conversation, "model" | "consents"> = {}) {
    const s = current();
    const now = Date.now();
    const existing = s.conversations.find((c) => c.id === id);
    const clean = messages.map(storable).filter((m): m is StoredMessage => !!m);
    if (!clean.length) return;
    const next: Conversation = existing
      ? { ...existing, ...meta, messages: clean, updatedAt: now, title: existing.titleSource === "user" || existing.title ? existing.title : autoTitle }
      : { id, title: autoTitle, titleSource: "auto", createdAt: now, updatedAt: now, messages: clean, ...meta };
    persist([next, ...s.conversations.filter((c) => c.id !== id)]);
  },
  rename(id: string, title: string): boolean {
    const t = title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
    const s = current();
    if (!t || !s.conversations.some((c) => c.id === id)) return false;
    persist(s.conversations.map((c) => (c.id === id ? { ...c, title: t, titleSource: "user" as const } : c)));
    return true;
  },
  remove(id: string): boolean {
    const s = current();
    if (!s.conversations.some((c) => c.id === id)) return false;
    persist(s.conversations.filter((c) => c.id !== id));
    return true;
  },
  /** The chat screen reports which conversation it shows. */
  setActive(id: string | null) {
    const s = current();
    if (s.activeId === id) return;
    snap = { ...s, activeId: id };
    emit();
  },
  /** Asks the open chat screen to start a new, separate conversation. */
  requestNewChat() {
    const s = current();
    snap = { ...s, newChatSeq: s.newChatSeq + 1 };
    emit();
  },
  /** Tests only. */
  _reset() {
    loadedFor = undefined;
    snap = { userId: null, conversations: [], dropped: 0, saveError: null, newChatSeq: 0, activeId: null };
  },
};

/** What is kept of a message: text and ready document references (never uploads in progress). */
function storable(m: any): StoredMessage | null {
  if (!m || typeof m.content !== "string" || (m.role !== "user" && m.role !== "assistant")) return null;
  const files = Array.isArray(m.files)
    ? m.files
        .filter((f: any) => f && (f.status === "ready" || f.status === "error"))
        .map((f: any) => ({ key: String(f.key), name: String(f.name), status: f.status, ...(f.info ? { info: f.info } : {}), ...(f.error ? { error: String(f.error) } : {}) }))
    : undefined;
  return {
    id: String(m.id),
    role: m.role,
    content: m.content,
    ...(typeof m.historyContent === "string" ? { historyContent: m.historyContent } : {}),
    ...(m.isError ? { isError: true } : {}),
    ...(files && files.length ? { files } : {}),
  };
}

/**
 * A useful title from the first message: the question itself (first line), or — for a document action
 * without a typed question — "<document name> — Summary / Data extraction / Bill of Materials".
 */
export function conversationTitle(opts: { text: string; mode: "chat" | "summary" | "extract" | "bom"; fileNames: string[] }): string {
  const text = opts.text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const docName = opts.fileNames.length ? opts.fileNames[0].replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_]+/g, " ").trim() : "";
  const more = opts.fileNames.length > 1 ? ` +${opts.fileNames.length - 1}` : "";
  const action = { summary: "Summary", extract: "Data extraction", bom: "Bill of Materials", chat: "" }[opts.mode];
  let title: string;
  if (text && !(opts.mode !== "chat" && !docName)) title = docName && opts.mode !== "chat" ? `${docName}${more} — ${text}` : text;
  else if (docName) title = action ? `${docName}${more} — ${action}` : `${docName}${more}`;
  else title = text || "New chat";
  return title.replace(/\s+/g, " ").slice(0, TITLE_MAX);
}

/** Today / Yesterday / Previous 7 days / Older, newest first within each. */
export function groupByDate(conversations: Conversation[], now = Date.now()) {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const today = day(now);
  const groups = [
    { key: "today", title: "Today", items: [] as Conversation[] },
    { key: "yesterday", title: "Yesterday", items: [] as Conversation[] },
    { key: "7days", title: "Previous 7 days", items: [] as Conversation[] },
    { key: "older", title: "Older", items: [] as Conversation[] },
  ];
  for (const c of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const d = (today - day(c.updatedAt)) / 86_400_000;
    groups[d <= 0 ? 0 : d <= 1 ? 1 : d <= 7 ? 2 : 3].items.push(c);
  }
  return groups.filter((g) => g.items.length);
}
