import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import { beforeEach } from "vitest";
// A screen loaded on demand may take over a second to arrive while all test files run side by side.
configure({ asyncUtilTimeout: 5000 });
// jsdom does not implement window.scrollTo (it only logs "Not implemented"); the app scrolls
// to top on route changes, so stub it for tests.
window.scrollTo = () => {};
import { chapters } from "@/features/reader/chapterMemory";
import { loadWords } from "@/i18n/strings";
import { setViewport } from "./viewport";

// Tests draw in either language at once; only main.tsx and a change of language have to wait for one.
await Promise.all([loadWords("en"), loadWords("ar")]);

// jsdom has no object URLs; the reader creates them for book resources, so give it a simple stand-in.
if (typeof URL.createObjectURL !== "function") {
  let counter = 0;
  const store = new Map<string, Blob>();
  URL.createObjectURL = (blob: Blob) => {
    const url = `blob:oneshelf/${++counter}`;
    store.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url: string) => { store.delete(url); };
}

// Node 25 and later bring a `localStorage` of their own, which is undefined unless Node is started with a file for
// it, and it takes the place of jsdom's. The tests are about a browser that has one, so give them one.
if (window.localStorage === undefined) {
  const held = new Map<string, string>();
  const storage: Storage = {
    get length() { return held.size; },
    clear: () => { held.clear(); },
    getItem: (key) => held.get(String(key)) ?? null,
    key: (index) => [...held.keys()][index] ?? null,
    removeItem: (key) => { held.delete(String(key)); },
    setItem: (key, value) => { held.set(String(key), String(value)); },
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

// Desktop unless a test says otherwise, and no remembered preferences leaking between tests.
beforeEach(() => {
  setViewport("desktop");
  chapters.clear();
  try {
    window.localStorage.clear();
  } catch {
    // Blocked storage is a valid state for the app, and for its tests.
  }
});

// jsdom has no IntersectionObserver or ResizeObserver; covers wait for the first, shelves measure with the second.
if (typeof IntersectionObserver === "undefined") {
  globalThis.IntersectionObserver = class {
    readonly root: Element | null = null;
    readonly rootMargin = "";
    readonly thresholds: ReadonlyArray<number> = [];
    private cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) { this.cb = cb; }
    observe(target: Element) {
      this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] { return []; }
  } as unknown as typeof IntersectionObserver;
}
if (typeof ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    constructor(_cb: ResizeObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// jsdom has no top layer. Browser tests verify real focus trapping and inertness.
HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
