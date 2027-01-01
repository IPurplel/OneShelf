import type { KeyboardEvent } from "react";

/** The side the next item lies on: a list written from right to left goes on to the left. */
export function forwardKey(element: Element): "ArrowRight" | "ArrowLeft" {
  return element.closest("[dir]")?.getAttribute("dir") === "rtl" ? "ArrowLeft" : "ArrowRight";
}

/** Arrow keys move between tabs the way they lie on the screen; Home and End go to the first and the last. */
export function handleTabKeys(event: KeyboardEvent<HTMLElement>) {
  const tab = (event.target as HTMLElement).closest<HTMLButtonElement>('[role="tab"]');
  if (tab === null || !event.currentTarget.contains(tab)) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    .filter((candidate) => !candidate.disabled);
  const current = tabs.indexOf(tab);
  if (current < 0 || tabs.length === 0) return;
  const vertical = event.currentTarget.getAttribute("aria-orientation") === "vertical";
  const forward = vertical ? "ArrowDown" : forwardKey(event.currentTarget);
  const backward = vertical ? "ArrowUp" : forward === "ArrowRight" ? "ArrowLeft" : "ArrowRight";
  let next: number;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  else if (event.key === forward) next = (current + 1) % tabs.length;
  else if (event.key === backward) next = (current - 1 + tabs.length) % tabs.length;
  else return;
  event.preventDefault();
  tabs[next]!.focus();
  tabs[next]!.click();
}
