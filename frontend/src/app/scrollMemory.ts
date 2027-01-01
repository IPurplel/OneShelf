import { useEffect, useLayoutEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

const KEY = "oneshelf.scroll";
const REMEMBERED = 50;
const WAIT_MS = 4000;
/** Any of these means the person has taken over. */
const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

const positions = new Map<string, number>((() => {
  try { return JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]") as [string, number][]; } catch { return []; }
})());

function keep() {
  try { window.sessionStorage.setItem(KEY, JSON.stringify([...positions].slice(-REMEMBERED))); } catch { /* only a reload forgets */ }
}

/** Goes to `top` as soon as the page is long enough: what was there before is often still being fetched. */
function comeBackTo(top: number): () => void {
  const stop = () => {
    observer?.disconnect();
    clearTimeout(timer);
    for (const hand of HANDS) window.removeEventListener(hand, stop);
  };
  const go = () => {
    window.scrollTo({ top });
    if (document.documentElement.scrollHeight - window.innerHeight >= top) stop();
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(go);
  const timer = setTimeout(stop, WAIT_MS);
  for (const hand of HANDS) window.addEventListener(hand, stop, { passive: true });
  observer?.observe(document.body);
  go();
  return stop;
}

/**
 * Back returns to the place on the page it was left at; a page opened anew starts at its top. `screen` names the page
 * on show: a change inside one (a tab, a filter, the next chapter) moves nothing. The reader keeps its own place.
 */
export function useScrollMemory(screen: string): void {
  const { key } = useLocation();
  const way = useNavigationType();
  useEffect(() => {
    window.history.scrollRestoration = "manual";
    window.addEventListener("pagehide", keep);
    return () => window.removeEventListener("pagehide", keep);
  }, []);
  useEffect(() => {
    const remember = () => {
      positions.delete(key);                     // moves it to the end: the oldest are forgotten first
      positions.set(key, window.scrollY);
    };
    window.addEventListener("scroll", remember, { passive: true });
    return () => window.removeEventListener("scroll", remember);
  }, [key]);
  useLayoutEffect(() => {
    if (screen === "/read") return;
    const before = way === "POP" ? positions.get(key) : undefined;
    if (before) return comeBackTo(before);
    window.scrollTo({ top: 0 });
  }, [screen]);                                  // eslint-disable-line react-hooks/exhaustive-deps
}
