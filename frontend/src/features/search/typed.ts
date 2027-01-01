import { useSyncExternalStore } from "react";

/**
 * What is being written in the search field. On a desk the field is in the top bar and what it finds is on the page,
 * so the two share it here; the address only knows what was asked for with Enter.
 */
let words = "";
const readers = new Set<() => void>();

export const setTyped = (next: string) => {
  if (next === words) return;
  words = next;
  for (const reader of readers) reader();
};
const listen = (reader: () => void) => { readers.add(reader); return () => { readers.delete(reader); }; };
export const useTyped = () => useSyncExternalStore(listen, () => words);
