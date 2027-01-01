import { useState } from "react";

import { personal } from "./storage";

export type WorkView = "covers" | "large" | "list";

const KEY = "view";
const isView = (value: string | null): value is WorkView => value === "covers" || value === "large" || value === "list";

/** How this account likes to see works on this device. */
export function useWorkView(): [WorkView, (view: WorkView) => void] {
  const [view, setView] = useState<WorkView>(() => {
    const kept = personal.get(KEY);
    return isView(kept) ? kept : "covers";
  });
  return [view, (next) => { setView(next); personal.set(KEY, next); }];
}
