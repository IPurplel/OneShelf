import type { ComponentProps, ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

/** On or off, for filters and moods: it answers at once and says its state by colour, edge and weight. */
export function Toggle({ on, icon, children, ...rest }: { on: boolean; icon?: IconName; children: ReactNode }
  & Omit<ComponentProps<"button">, "children" | "aria-pressed" | "className">) {
  return <button type="button" {...rest} className="chip" aria-pressed={on}>{icon && <Icon name={icon} size={18} />}{children}</button>;
}

/** Toggles that belong together. `line` keeps them on one line that scrolls, for filters above results. */
export function Toggles({ label, line = false, children }: { label: string; line?: boolean; children: ReactNode }) {
  return <div className={line ? "toggles toggles--line" : "toggles"} role="group" aria-label={label}>{children}</div>;
}
