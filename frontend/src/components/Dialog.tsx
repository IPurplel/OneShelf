import type { ReactNode, RefObject } from "react";

import { ModalSurface } from "./ModalSurface";

/** One question in the middle of the page. `actions`: the way out first, what it is about last. */
export function Dialog({ title, children, actions, onClose, wide = false, describedBy, initialFocus }: {
  title: string; children?: ReactNode; actions?: ReactNode; onClose: () => void; wide?: boolean;
  describedBy?: string; initialFocus?: RefObject<HTMLElement | null>;
}) {
  return (
    <ModalSurface className={wide ? "dialog dialog--wide" : "dialog"} title={title} onClose={onClose} describedBy={describedBy} initialFocus={initialFocus}>
      <h2><bdi>{title}</bdi></h2>
      {children}
      {actions && <div className="dialog__actions">{actions}</div>}
    </ModalSurface>
  );
}
