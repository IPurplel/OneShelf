import type { FocusEvent, PointerEvent } from "react";

import { chapters } from "./chapterMemory";

/** A pointer that only crosses a list of chapters wants none of them; one that rests on a row is about to press it. */
const REST_MS = 120;
/** A finger that comes down may be scrolling: the browser cancels the pointer as soon as it knows. */
const TOUCH_MS = 60;

let waiting: ReturnType<typeof setTimeout> | null = null;

function forget(): void {
  if (waiting !== null) clearTimeout(waiting);
  waiting = null;
}

/** The chapter a link opens in the page reader; a link to a named file format opens a book instead. */
function chapterOf(target: EventTarget | null): string | null {
  const href = target instanceof Element ? target.closest("a[href]")?.getAttribute("href") : null;
  const [path, query] = (href ?? "").split("?");
  const unitId = path!.startsWith("/read/") ? decodeURIComponent(path!.slice("/read/".length)) : "";
  return unitId !== "" && !new URLSearchParams(query).has("format") ? unitId : null;
}

function soon(target: EventTarget | null, delay: number): void {
  const unitId = chapterOf(target);
  if (unitId === null) return;
  forget();
  waiting = setTimeout(() => { waiting = null; chapters.warm(unitId); }, delay);
}

/**
 * Spread on any element with chapter links in it: the chapter someone is about to open starts getting ready when
 * they point at it, press it or reach it with the keyboard, which is before the click arrives.
 */
export const chapterIntent = {
  onPointerOver: (event: PointerEvent) => { if (event.pointerType !== "touch") soon(event.target, REST_MS); },
  onPointerOut: forget,
  onPointerDown: (event: PointerEvent) => {
    const unitId = chapterOf(event.target);
    if (unitId === null) return;
    if (event.pointerType === "touch") { soon(event.target, TOUCH_MS); return; }
    forget();
    chapters.warm(unitId);
  },
  onPointerCancel: forget,
  onFocus: (event: FocusEvent) => soon(event.target, REST_MS),
};
