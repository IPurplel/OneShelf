import { useEffect, useRef, useSyncExternalStore } from "react";

/** Whether OneShelf answers. Learned from the requests the interface makes anyway; it asks by itself only while it does not. */
const ASK_AGAIN_MS = 4000;
/** Something in front of OneShelf (a proxy, a tunnel) that answers for it because it could not reach it. */
export const inItsPlace = (status: number) => status >= 502 && status <= 504;
let reachable = true;
let asking = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next && timer !== null) { clearTimeout(timer); timer = null; }
  if (reachable === next) return;
  reachable = next;
  for (const listener of listeners) listener();
}

async function ask() {
  if (asking) return;
  asking = true;
  const answers = await fetch("/api/health", { cache: "no-store" }).then((response) => !inItsPlace(response.status), () => false);
  asking = false;
  set(answers);
  if (!answers) { if (timer !== null) clearTimeout(timer); timer = setTimeout(() => { void ask(); }, ASK_AGAIN_MS); }
}

export const connection = {
  /** A request got an answer, whatever it was. */
  answered: () => set(true),
  /** A request got none. One can fail by itself, so this asks before saying that OneShelf is away. */
  failed: () => { void ask(); },
  reachable: () => reachable,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
};

export function useReachable(): boolean {
  return useSyncExternalStore(connection.subscribe, connection.reachable);
}

/** What to do, each time, once OneShelf answers again after it did not. */
export function useOnReturn(act: () => void): void {
  const latest = useRef(act);
  useEffect(() => { latest.current = act; });
  useEffect(() => connection.subscribe(() => { if (connection.reachable()) latest.current(); }), []);
}
