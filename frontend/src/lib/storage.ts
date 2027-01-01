import { FIRST_ACCOUNT, storageAccount } from "@/api/account";

/** From before accounts: what one reader had chosen, which now belongs to the first account. */
const OLD = "oneshelf.reader.";
const keyOf = (account: string, name: string) => `oneshelf.${account}.${name}`;

/**
 * What one account keeps on this device: its name is part of the key, so nobody sees another person's choices. What
 * belongs to the device itself (language, theme) does not go through here. Blocked or full storage is normal (private
 * windows): then nothing is kept, and nothing breaks.
 */
export const personal = {
  get(name: string): string | null {
    try { return window.localStorage.getItem(keyOf(storageAccount(), name)); } catch { return null; }
  },
  set(name: string, value: string): void {
    try { window.localStorage.setItem(keyOf(storageAccount(), name), value); } catch { /* not kept */ }
  },
  /** The names that begin with `start`, of this account only. */
  names(start: string): string[] {
    try {
      const own = keyOf(storageAccount(), ""), store = window.localStorage;
      return Array.from({ length: store.length }, (_, at) => store.key(at)!)
        .filter((key) => key.startsWith(own + start)).map((key) => key.slice(own.length));
    } catch { return []; }
  },
  remove(name: string): void {
    try { window.localStorage.removeItem(keyOf(storageAccount(), name)); } catch { /* nothing to remove */ }
  },
};

/** Once: the reader's old choices move to the first account. Something it has chosen since is newer and stays. */
export function moveOldKeys(): void {
  try {
    const store = window.localStorage;
    const old = Array.from({ length: store.length }, (_, at) => store.key(at)!).filter((key) => key.startsWith(OLD));
    for (const key of old) {
      const now = keyOf(FIRST_ACCOUNT, key.slice("oneshelf.".length));
      if (store.getItem(now) === null) store.setItem(now, store.getItem(key)!);
      store.removeItem(key);
    }
  } catch {
    // Nothing could be kept before either.
  }
}
