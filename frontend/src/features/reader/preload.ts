type ReaderModule = typeof import("./ReadRoute");
let loaded: ReaderModule | null = null;

/** The reader's code, loaded on demand: the reader route and the preload below share this one import. */
export const loadReader = (): Promise<ReaderModule> => import("./ReadRoute").then((module) => (loaded = module));

/**
 * The reader route for `React.lazy`. Code that is here already answers in the same step: a promise, even a kept
 * one, would put the loading state on screen first, and React then leaves that there for 300 ms.
 */
export function readerRoute(): Promise<{ default: ReaderModule["ReadRoute"] }> {
  if (loaded === null) return loadReader().then((module) => ({ default: module.ReadRoute }));
  const here = { default: loaded.ReadRoute };
  return { then: (resolve: (module: typeof here) => void) => { resolve(here); } } as unknown as Promise<typeof here>;
}

/** Fetch the reader's code while a Work is on screen, so pressing Read does not wait for its download. */
export function preloadReader(): void {
  const start = () => { void loadReader().catch(() => {}); };
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(start, { timeout: 2000 });
  else window.setTimeout(start, 200);
}
