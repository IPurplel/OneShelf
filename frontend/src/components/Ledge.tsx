import type { CSSProperties } from "react";

/**
 * The board things stand on. With `read` (0 to 1) its first part is filled: how far this has been read. The colour is
 * never the only sign, so say the same in words beside it.
 */
export function Ledge({ read }: { read?: number | null }) {
  return (
    <span className="ledge" aria-hidden="true">
      {!!read && <span className="ledge__read" style={{ "--read": Math.min(1, read) } as CSSProperties} />}
    </span>
  );
}
