import { useEffect, useMemo } from "react";

import { api } from "@/api/client";

/** One write for all the pages turned meanwhile. The first is sent at once: it says which chapter is being read. */
const GATHER_MS = 10_000;

/**
 * Tells the library that a chapter is genuinely being read (§19).
 *
 * The library remembers which chapter that is and compares how far was reached with a threshold, so the furthest
 * point of a few page turns says the same as each of them. Writes go one after the other, and what is gathered
 * is sent when the chapter or the page is left.
 */
function engagementSession(unitId: string) {
  let reached = -1;
  let told = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sent: Promise<unknown> = Promise.resolve();
  const flush = (): Promise<unknown> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (reached > told) {
      const fraction = told = reached;
      sent = sent.then(() => api.post(`/api/reader/units/${unitId}/engagement`, { fraction, interacted: true }))
        .catch(() => {});
    }
    return sent;
  };
  const engage = (fraction: number): void => {
    reached = Math.max(reached, fraction);
    if (timer !== null || reached <= told) return;
    void flush();
    timer = setTimeout(() => { timer = null; engage(reached); }, GATHER_MS);
  };
  return { engage, flush };
}

export function useEngagement(unitId: string) {
  const session = useMemo(() => engagementSession(unitId), [unitId]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") void session.flush(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", session.flush);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", session.flush);
      void session.flush();
    };
  }, [session]);
  return session;
}
