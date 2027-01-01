import { useLayoutEffect, useReducer, useRef, type RefObject } from "react";

/** Fewer than this are simply all there. */
const WHOLE = 60;
/** What is drawn before anything can be measured: about a screen, on a phone and on a desk. */
export const firstScreen = () => (window.innerWidth < 900 ? 12 : 28);
/** How much is kept ready above and below, in heights of the window: at once, and a moment after that is shown. */
const AT_ONCE = 0.2, AROUND = 1.2;

export type Part = { from: number; to: number; before: number; after: number };

/** Which rows are near the view, when `heights` says how high each one is and the first starts at `top` of the window. */
export function rowsNear(heights: readonly number[], top: number, view: number, around = AROUND): { first: number; last: number; before: number; after: number } {
  const from = -view * around, to = view * (1 + around);
  let at = top, first = heights.length, last = 0, before = 0, after = 0;
  heights.forEach((height, row) => {
    const end = at + height;
    if (end < from) before += height;
    else if (at > to) after += height;
    else { first = Math.min(first, row); last = row + 1; }
    at = end;
  });
  // Scrolled past all of it: the nearest end stays, so there is always something to measure.
  if (last === 0) return before > 0 ? { first: heights.length - 1, last: heights.length, before: before - heights.at(-1)!, after: 0 }
    : { first: 0, last: 1, before: 0, after: after - heights[0]! };
  return { first, last, before, after };
}

/**
 * A list of hundreds draws only what is near the view, and keeps the room of the rest: a phone took most of a second
 * to open a shelf of 300 works, and again for every change of their order. `keys` name the items, `shape` what else
 * decides how high they are. Where nothing can be measured, all of them are drawn.
 */
export function useNearView(list: RefObject<HTMLElement | null>, keys: readonly string[], shape: string): Part {
  const all = keys.length;
  const [, draw] = useReducer((count: number) => count + 1, 0);
  const part = useRef<Part | null>(null);
  part.current ??= { from: 0, to: Math.min(all, firstScreen()), before: 0, after: 0 };
  const known = useRef({ shape: "", heights: new Map<string, number>() });
  const many = all > WHOLE;
  const now = useRef(keys);
  now.current = keys;

  useLayoutEffect(() => {
    if (!many) return;
    const look = (around = AROUND) => {
      const node = list.current;
      if (node === null) return;
      const names = now.current, { from, to } = part.current!;
      const style = getComputedStyle(node), cells = [...node.children] as HTMLElement[];
      const width = node.clientWidth, across = style.display === "grid" ? style.gridTemplateColumns.split(" ").length : 1;
      const gap = parseFloat(style.rowGap) || 0;
      if (known.current.shape !== `${shape} ${width} ${across}`) known.current = { shape: `${shape} ${width} ${across}`, heights: new Map() };
      const { heights } = known.current;
      cells.forEach((cell, index) => { const key = names[from + index]; if (key !== undefined && cell.offsetHeight > 0) heights.set(key, cell.offsetHeight + gap); });
      const next = { from: 0, to: names.length, before: 0, after: 0 };
      if (heights.size > 0) {
        const usual = [...heights.values()].reduce((sum, height) => sum + height, 0) / heights.size;
        const rows = Array.from({ length: Math.ceil(names.length / across) }, (_, row) => {
          const own = names.slice(row * across, (row + 1) * across).map((key) => heights.get(key) ?? 0);
          return Math.max(...own) || usual;
        });
        const near = rowsNear(rows, node.getBoundingClientRect().top, window.innerHeight, around);
        Object.assign(next, { from: near.first * across, to: Math.min(names.length, near.last * across), before: near.before, after: near.after });
      }
      if (next.from === from && next.to === to && Math.abs(next.before - part.current!.before) < 1 && Math.abs(next.after - part.current!.after) < 1) return;
      part.current = next;
      draw();
    };
    let asked = 0;
    const soon = () => { if (asked === 0) asked = requestAnimationFrame(() => { asked = 0; look(); }); };
    // First what is seen, so an answer never waits for works outside the view; those come right after it is shown.
    look(AT_ONCE);
    const rest = setTimeout(look, 60);
    window.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    return () => {
      clearTimeout(rest);
      cancelAnimationFrame(asked);
      window.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
    };
  }, [keys, shape, many, list]);

  if (!many) return { from: 0, to: all, before: 0, after: 0 };
  const { from, to, before, after } = part.current;
  return from >= all ? { from: 0, to: Math.min(all, firstScreen()), before: 0, after: 0 } : { from, to: Math.min(to, all), before, after };
}
