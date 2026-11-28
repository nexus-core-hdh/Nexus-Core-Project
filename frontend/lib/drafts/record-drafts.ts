// Unsaved-draft store for record screens (e.g. a Style Card's General / BOM / Wash & Care sections).
//
// Why: a record route (/plm/style-cards/[id]) is not kept mounted by the Workspace stack — switching to
// another workspace tab navigates away and unmounts it, and the card's own inner tabs (Radix Tabs)
// unmount their inactive panels too. Without this, every unsaved edit vanished on the way back.
//
// Where: sessionStorage of THIS browser tab only — never sent to the backend or any other service,
// never shared with another browser tab. A draft survives navigation and a page reload, and is gone
// when the browser tab is closed, when its workspace tab is closed (see workspace-tab-bar.tsx), on
// logout, or when its section is saved / discarded.
//
// Keys are namespaced per user, entity, record and section — never one global object:
//   nexus-draft:v1:<userId>:<entity>:<recordId>:<section>
// Each entry keeps the JSON of the server value the edits started from (`base`), so a screen can tell
// the user when the saved record changed underneath their draft.

import { getCurrentUser } from "@/lib/auth";

export interface DraftScope {
  /** Entity type, e.g. "style-card". */
  entity: string;
  /** The record's own id — drafts never cross records. */
  recordId: string;
  /** Form section, e.g. "general", "bom", "study:<templateId>". */
  section: string;
  /** The Workspace tab that owns the record (closing that tab discards its drafts). */
  tabKey?: string;
}

export interface DraftEntry {
  /** JSON of the server value the draft started from. */
  base: string;
  value: unknown;
  updatedAt: number;
  tabKey?: string;
}

const DRAFT_PREFIX = "nexus-draft:v1:";
const UI_PREFIX = "nexus-draft-ui:v1:";

const part = (v: string) => encodeURIComponent(v);
function userPart(): string {
  try {
    return part(String(getCurrentUser()?.id ?? "anonymous"));
  } catch {
    return "anonymous";
  }
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null; // blocked storage (privacy mode / policy): drafts simply are not kept
  }
}

const recordPrefix = (entity: string, recordId: string) => `${DRAFT_PREFIX}${userPart()}:${part(entity)}:${part(recordId)}:`;
export const draftKey = (s: DraftScope) => recordPrefix(s.entity, s.recordId) + part(s.section);

// ── change notification (same tab; sessionStorage is never shared between tabs) ──────────────
let version = 0;
const listeners = new Set<() => void>();
function emit() {
  version++;
  listeners.forEach((l) => l());
}
export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const getDraftsVersion = () => version;

function draftEntries(): Array<[string, DraftEntry]> {
  const s = storage();
  if (!s) return [];
  const own = DRAFT_PREFIX + userPart() + ":";
  const out: Array<[string, DraftEntry]> = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (!key || !key.startsWith(own)) continue;
    const entry = parse(s.getItem(key));
    if (entry) out.push([key, entry]);
  }
  return out;
}

function parse(raw: string | null): DraftEntry | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw);
    return e && typeof e === "object" && typeof e.base === "string" && "value" in e ? (e as DraftEntry) : null;
  } catch {
    return null;
  }
}

export function readDraft(scope: DraftScope): DraftEntry | null {
  return parse(storage()?.getItem(draftKey(scope)) ?? null);
}

/** Saves the draft (keeping the `base` of an existing draft). False when the browser refused to store it. */
export function writeDraft(scope: DraftScope, value: unknown, base: string): boolean {
  const s = storage();
  if (!s) return false;
  const key = draftKey(scope);
  const existing = parse(s.getItem(key));
  const entry: DraftEntry = { base: existing?.base ?? base, value, updatedAt: Date.now(), tabKey: scope.tabKey ?? existing?.tabKey };
  try {
    const raw = JSON.stringify(entry);
    if (s.getItem(key) === raw) return true;
    const had = existing !== null;
    s.setItem(key, raw);
    if (!had) emit();
    return true;
  } catch {
    return false; // quota exceeded
  }
}

export function clearDraft(scope: DraftScope): void {
  const s = storage();
  const key = draftKey(scope);
  if (s && s.getItem(key) !== null) {
    s.removeItem(key);
    emit();
  }
}

function removeWhere(match: (key: string, entry: DraftEntry) => boolean): void {
  const s = storage();
  if (!s) return;
  const doomed = draftEntries().filter(([k, e]) => match(k, e)).map(([k]) => k);
  doomed.forEach((k) => s.removeItem(k));
  if (doomed.length) emit();
}

export function recordHasDrafts(entity: string, recordId: string): boolean {
  const prefix = recordPrefix(entity, recordId);
  return draftEntries().some(([k]) => k.startsWith(prefix));
}

export function clearRecordDrafts(entity: string, recordId: string): void {
  const prefix = recordPrefix(entity, recordId);
  removeWhere((k) => k.startsWith(prefix));
}

/** True when a Workspace tab's record has unsaved drafts (even while that record's page is unmounted). */
export function tabHasDrafts(tabKey: string): boolean {
  return draftEntries().some(([, e]) => e.tabKey === tabKey);
}

export function clearTabDrafts(tabKey: string): void {
  removeWhere((_k, e) => e.tabKey === tabKey);
}

export function anyDrafts(): boolean {
  return draftEntries().length > 0;
}

/** Logout: drop every draft and remembered screen position in this browser tab, for every user. */
export function clearAllDrafts(): void {
  const s = storage();
  if (!s) return;
  for (let i = s.length - 1; i >= 0; i--) {
    const key = s.key(i);
    if (key && (key.startsWith(DRAFT_PREFIX) || key.startsWith(UI_PREFIX))) s.removeItem(key);
  }
  emit();
}

// ── per-record screen position (selected inner tab, selected template) — never "unsaved data" ──
const uiKey = (entity: string, recordId: string, name: string) => `${UI_PREFIX}${userPart()}:${part(entity)}:${part(recordId)}:${part(name)}`;

export function readUiState(entity: string, recordId: string, name: string): string | null {
  try {
    return storage()?.getItem(uiKey(entity, recordId, name)) ?? null;
  } catch {
    return null;
  }
}

export function writeUiState(entity: string, recordId: string, name: string, value: string): void {
  try {
    storage()?.setItem(uiKey(entity, recordId, name), value);
  } catch {
    /* best effort */
  }
}
