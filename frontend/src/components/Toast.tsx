import { useEffect, useRef, useSyncExternalStore } from "react";

import { Icon } from "./Icon";

type Toast = { id: number; kind: "success" | "error"; text: string; action?: { label: string; onSelect: () => void } };

const STAYS_MS = 5000, STAYS_WITH_ACTION_MS = 10000;
let shown: readonly Toast[] = [];
let lastId = 0;
const listeners = new Set<() => void>();
const change = (next: readonly Toast[]) => { shown = next; for (const listener of listeners) listener(); };
const remove = (id: number) => change(shown.filter((toast) => toast.id !== id));
const add = (kind: Toast["kind"]) => (text: string, action?: Toast["action"]) => {
  lastId += 1;
  // Two at most: the newest word matters, a pile of them does not.
  change([...shown, { id: lastId, kind, text, action }].slice(-2));
};

/**
 * A short word after an action that leaves no other trace on the page. What needs an answer, or can still be read
 * later, belongs on the page (`Notice`) instead: a toast goes away by itself.
 */
export const toast = { success: add("success"), error: add("error") };

function Line({ toast: { id, kind, text, action } }: { toast: Toast }) {
  const waiting = useRef(false);
  useEffect(() => {
    let left = action ? STAYS_WITH_ACTION_MS : STAYS_MS;
    // It waits while it is pointed at or holds the focus: reading slowly must not lose it (WCAG 2.2.1).
    const timer = setInterval(() => { if (!waiting.current && (left -= 250) <= 0) remove(id); }, 250);
    return () => clearInterval(timer);
  }, [id, action]);
  const wait = (value: boolean) => () => { waiting.current = value; };
  return (
    <div className="toast" role={kind === "error" ? "alert" : undefined} onPointerEnter={wait(true)} onPointerLeave={wait(false)} onFocus={wait(true)} onBlur={wait(false)}>
      <Icon name={kind === "error" ? "attention" : "check"} size={20} />
      <span className="toast__text">{text}</span>
      {action && <button type="button" className="button" onClick={() => { remove(id); action.onSelect(); }}>{action.label}</button>}
    </div>
  );
}

/** Where toasts appear; once, beside the whole interface. */
export function Toasts() {
  const box = useRef<HTMLDivElement>(null);
  const toasts = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => shown);
  const newest = toasts.at(-1)?.id;
  // Shown again for each new one, which puts it above a dialog opened in the meantime.
  useEffect(() => {
    const layer = box.current!;
    if (newest === undefined || layer.showPopover === undefined) return;
    layer.showPopover();
    return () => layer.hidePopover();
  }, [newest]);
  return <div ref={box} popover="manual" className="toasts" aria-live="polite">{toasts.map((each) => <Line key={each.id} toast={each} />)}</div>;
}
