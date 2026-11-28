"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { clearDraft, draftKey, readDraft, writeDraft, type DraftScope } from "@/lib/drafts/record-drafts";

/** The server's value for one draft scope: `key` is draftKey(scope) of the record it was loaded for. */
export interface DraftServerValue<T> {
  key: string;
  value: T;
}

export interface RecordDraft {
  /** The first value for the current record has been applied (draft or server) — render the form now. */
  ready: boolean;
  /** The section holds edits that are not saved. */
  dirty: boolean;
  /** The current edits were restored from an earlier visit (not typed since this screen opened). */
  restored: boolean;
  /** The saved record changed after these unsaved edits began. */
  serverChanged: boolean;
  /** The browser refused to keep the draft (storage full / blocked) — edits live only on screen. */
  storageFailed: boolean;
  /** Drop the draft and show the latest saved data again. */
  discard: () => void;
  /** Call after a SUCCESSFUL save with exactly the value that was saved. Clears the draft; edits made
   *  while the save was running stay a draft. A failed save must not call this — the draft stays. */
  markSaved: (saved: unknown) => void;
}

const stable = (v: unknown) => (v === undefined ? "undefined" : JSON.stringify(v));

/**
 * Keeps one form section's unsaved edits in the record draft store (lib/drafts/record-drafts.ts).
 *
 * The component keeps owning its state; this hook decides WHAT that state is set to:
 *  - First server value for a record: the saved draft if there is one (restored), else the server value.
 *  - Later server values (reload after save, another section saving the record): applied only while
 *    the section is clean — a reload never overwrites unsaved edits.
 *  - Server values for another record (a late response after switching records) are ignored.
 *  - Every change of `current` is written as the draft; back to the saved value = no draft.
 *
 * `scope` null disables drafts: every server value is applied as it arrives (the old behaviour) —
 * used where a shared component runs for a screen that does not keep drafts (e.g. Work Order BOM).
 */
export function useRecordDraft<T>(
  scope: DraftScope | null,
  server: DraftServerValue<T> | null,
  current: T,
  apply: (value: T) => void,
): RecordDraft {
  const scopeKey = scope ? draftKey(scope) : null;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const currentRef = useRef(current);
  currentRef.current = current;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const st = useRef<{ scopeKey: string | null; init: boolean; baseline: string | null; lastServer: DraftServerValue<T> | null }>({
    scopeKey: null, init: false, baseline: null, lastServer: null,
  });
  const [baseline, setBaseline] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [serverChanged, setServerChanged] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const [readyKey, setReadyKey] = useState<string | null>(null);

  const setBase = (json: string | null) => {
    st.current.baseline = json;
    setBaseline(json);
  };

  useEffect(() => {
    if (!server) return;
    const s = st.current;
    if (!scope || !scopeKey) {
      if (s.lastServer === server) return;
      s.lastServer = server;
      applyRef.current(server.value);
      return;
    }
    if (server.key !== scopeKey) return; // a response for another record — never applied here
    if (s.scopeKey !== scopeKey) {
      s.scopeKey = scopeKey;
      s.init = false;
      s.lastServer = null;
    }
    if (s.lastServer === server) return; // same value again (StrictMode re-run, unrelated re-render)
    s.lastServer = server;
    const serverJson = stable(server.value);
    if (!s.init) {
      s.init = true;
      setBase(serverJson);
      setReadyKey(scopeKey);
      const draft = readDraft(scope);
      if (draft && stable(draft.value) !== serverJson) {
        applyRef.current(draft.value as T);
        setRestored(true);
        setServerChanged(draft.base !== serverJson);
      } else {
        if (draft) clearDraft(scope);
        applyRef.current(server.value);
        setRestored(false);
        setServerChanged(false);
      }
      return;
    }
    const dirty = stable(currentRef.current) !== s.baseline;
    setBase(serverJson);
    if (!dirty) {
      applyRef.current(server.value);
      setRestored(false);
      setServerChanged(false);
    } else {
      setServerChanged(true); // keep the user's edits; they can Discard to see the new saved data
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server, scopeKey]);

  // Persist every change: a draft while it differs from the saved value, nothing once it matches.
  useEffect(() => {
    const s = st.current;
    const sc = scopeRef.current;
    if (!sc || !scopeKey || !s.init || s.scopeKey !== scopeKey || s.baseline === null) return;
    const json = stable(current);
    if (json === s.baseline) {
      clearDraft(sc);
      setStorageFailed(false);
      return;
    }
    setStorageFailed(!writeDraft(sc, current, s.baseline));
  }, [current, baseline, scopeKey]);

  const dirty = useMemo(
    () => !!scopeKey && st.current.init && st.current.scopeKey === scopeKey && baseline !== null && stable(current) !== baseline,
    [current, baseline, scopeKey],
  );

  const discard = useCallback(() => {
    const sc = scopeRef.current;
    const last = st.current.lastServer;
    if (sc) clearDraft(sc);
    if (last) {
      setBase(stable(last.value));
      applyRef.current(last.value);
    }
    setRestored(false);
    setServerChanged(false);
  }, []);

  const markSaved = useCallback((saved: unknown) => {
    const sc = scopeRef.current;
    if (!sc) return;
    setBase(stable(saved));
    if (stable(currentRef.current) === stable(saved)) clearDraft(sc);
    setRestored(false);
    setServerChanged(false);
  }, []);

  const ready = !scopeKey || readyKey === scopeKey;
  return { ready, dirty, restored, serverChanged, storageFailed, discard, markSaved };
}
