import { useId, useState, type ReactNode } from "react";

import { Icon } from "@/components/Icon";
import "./settings.css";

/** What few people need: one press away and named for what is in it, never hidden and never in the way. */
export function Advanced({ label, startsOpen = false, children }: {
  label: string;
  /** For somebody who was sent to what is in it. */
  startsOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(startsOpen);
  const inside = useId();
  return (
    <div className="fold">
      <button type="button" className="fold__button" aria-expanded={open} aria-controls={inside} onClick={() => setOpen(!open)}>
        <span>{label}</span><Icon name="chevronEnd" size={18} />
      </button>
      {open && <div id={inside} className="fold__body">{children}</div>}
    </div>
  );
}
