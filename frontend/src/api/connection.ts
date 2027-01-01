import { useSyncExternalStore } from "react";

/** Whether OneShelf answers. Learned from the requests the interface makes anyway; it asks by itself only while it does not. */
const ASK_AGAIN_MS = 4000;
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
  // Something in front of OneShelf that answers for it (502 to 504) is not OneShelf.
  const answers = await fetch("/api/health", { cache: "no-store" }).then((response) => response.status < 502 || response.status > 504, () => false);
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
