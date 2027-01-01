import { useCallback, useEffect, useMemo, useState } from "react";

import { ApiError, api } from "@/api/client";
import { connection } from "@/api/connection";
import { forgetUnsaved, keepUnsaved, opened, stillCounts, unheard, unsaved } from "./unsaved";

export type ProgressState = { read_state: string; fraction: number | null; locator: unknown; revision: number };
type Position = { fraction: number; locator: unknown };
const DEBOUNCE_MS = 1200;
/** The position comes from the library's own database. When even that is slow, reading begins without it. */
const POSITION_WAIT_MS = 1500;
/** Where a chapter's last known position is kept between two openings of it. */
type Memory = { recall: () => ProgressState | null; remember: (state: ProgressState) => void };

/** Each mounted unit owns its queue and revision, including writes that finish after navigation. */
function progressSession(unitId: string, memory?: Memory) {
  const path = `/api/reader/units/${unitId}/progress`;
  let revision = 0;
  let ready = false;
  let writing = false;
  let due = false;
  let pending: Position | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let initial: Promise<ProgressState> | null = null;
  const remembered = memory?.recall() ?? null;
  /** Read here before and never heard by the library. It is shown in place of an older one, and sent by this session. */
  const left = unsaved(unitId);
  const showsLeft = left !== null && (remembered === null || stillCounts(left, remembered));
  const recalled: ProgressState | null = showsLeft
    ? { read_state: "partial", fraction: left.fraction, locator: left.locator, revision: left.revision ?? -1 } : remembered;
  const clearTimer = () => { if (timer !== null) clearTimeout(timer); timer = null; };

  const send = async () => {
    if (!ready || writing || !due || pending === null) return;
    const payload = pending;
    pending = null;
    due = false;
    writing = true;
    try {
      const state = await api.post<ProgressState>(path, { ...payload, revision });
      revision = state.revision;
      if (pending === null) { memory?.remember(state); forgetUnsaved(unitId); }
    } catch (error) {
      if (error instanceof ApiError && error.code === "STALE_PROGRESS") {
        // Another tab wins. Never replay a position recorded against the superseded revision.
        ready = false;
        try {
          const newer = await api.get<ProgressState>(path);
          revision = newer.revision;
          memory?.remember(newer);
          ready = true;
        }
        catch { initial = null; /* Retry the revision on the next explicit flush. */ }
        pending = null;
        due = false;
        clearTimer();
        forgetUnsaved(unitId);
      } else {
        // Keep the latest position until the library answers again; do not spin while it is away.
        pending ??= payload;
        if (unheard(error)) keepUnsaved(unitId, { ...pending, revision });
        due = false;
      }
    } finally {
      writing = false;
    }
    void send();
  };
  const load = (): Promise<ProgressState> => initial ??= api.get<ProgressState>(path).then((state) => {
      const leftCounts = left !== null && stillCounts(left, state);
      if (!leftCounts && recalled !== null && state.revision > recalled.revision
          && JSON.stringify(state.locator) !== JSON.stringify(recalled.locator)) {
        // Moved on somewhere else since: a page turned here before that was known was turned from the old position.
        // (The same place with a higher revision is what was remembered here, saved in the meantime.)
        pending = null;
        due = false;
        clearTimer();
      }
      revision = state.revision;
      ready = true;
      if (pending === null) {
        // Looked up again: the session before this one may have failed to save only after this one began.
        const kept = unsaved(unitId);
        if (kept !== null && stillCounts(kept, state)) {
          pending = { fraction: kept.fraction, locator: kept.locator };
          due = true;
          state = { ...state, read_state: "partial", ...pending };
        } else if (kept !== null) forgetUnsaved(unitId);
        memory?.remember(state);
      }
      void send();
      return state;
    }).catch((error) => { initial = null; throw error; });
  const flush = () => {
    clearTimer();
    due = true;
    if (!ready && (pending !== null || unsaved(unitId) !== null)) void load().catch((error) => {
      if (pending !== null && unheard(error)) keepUnsaved(unitId, { ...pending, revision: showsLeft ? left.revision : recalled?.revision ?? null });
    });
    else void send();
  };
  return {
    load,
    recalled,
    /** Known from this visit, so shown at once. A place that was only left unsaved waits for the library's answer. */
    atOnce: remembered !== null,
    record: (fraction: number, locator: unknown) => {
      pending = { fraction, locator };
      // Not saved yet, so it carries the revision it was read against: a newer one from elsewhere still wins.
      memory?.remember({ read_state: "partial", fraction, locator, revision });
      clearTimer();
      timer = setTimeout(flush, DEBOUNCE_MS);
    },
    flush,
    setRevision: (value: number) => { revision = value; },
  };
}

/**
 * Debounced, serialized saves; opening/resuming a reader never writes a position, except one read here before that
 * could not be saved then.
 *
 * With a memory, `stored` is what it recalls until the library answers, and `settled` says whether to go on
 * waiting for a position. A write always carries the revision the library answered with, never a recalled one.
 */
export function useProgress(unitId: string, memoryOf?: (unitId: string) => Memory) {
  const session = useMemo(() => progressSession(unitId, memoryOf?.(unitId)), [unitId, memoryOf]);
  const [loaded, setLoaded] = useState<{ session: typeof session; state: ProgressState | null } | null>(null);
  useEffect(() => {
    let live = true;
    const giveUp = () => { if (live) setLoaded((known) => (known?.session === session ? known : { session, state: null })); };
    const timer = setTimeout(giveUp, POSITION_WAIT_MS);
    const ask = () => session.load().then((state) => { if (live) setLoaded({ session, state }); }).catch(giveUp);
    void ask().finally(() => clearTimeout(timer));
    const onHidden = () => { if (document.visibilityState === "hidden") session.flush(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", session.flush);
    const close = opened(unitId);
    const unsubscribe = connection.subscribe(() => {
      if (!connection.reachable()) return;
      session.flush();
      // Opened from what this device remembers: now the library says whether that is still the last place.
      if (session.recalled !== null) void ask();
    });
    return () => {
      live = false;
      close();
      unsubscribe();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", session.flush);
      session.flush();
    };
  }, [session, unitId]);
  const record = useCallback((fraction: number, locator: unknown) => session.record(fraction, locator), [session]);
  const answered = loaded?.session === session ? loaded : null;
  return { record, flush: session.flush, setRevision: session.setRevision,
           stored: answered?.state ?? (answered !== null || session.atOnce ? session.recalled : null),
           settled: answered !== null || session.atOnce };
}
