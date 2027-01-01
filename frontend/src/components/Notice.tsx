import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

const ICONS: Record<"info" | "problem" | "success", IconName> = { info: "info", problem: "attention", success: "check" };

/**
 * Something the page has to say, where it belongs: what happened, and the one thing to do as its `action`. A problem is
 * read out at once, a success when there is a pause.
 */
export function Notice({ kind = "info", title, action, children }: {
  kind?: "info" | "problem" | "success"; title?: string; action?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={kind === "info" ? "notice" : `notice notice--${kind}`} role={kind === "problem" ? "alert" : kind === "success" ? "status" : undefined}>
      <span className="notice__icon"><Icon name={ICONS[kind]} size={20} /></span>
      <div className="notice__text">{title && <p className="notice__title">{title}</p>}{children}</div>
      {action}
    </div>
  );
}
