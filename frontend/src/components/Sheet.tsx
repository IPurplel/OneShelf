import { useLayoutEffect, useRef, type ReactNode } from "react";

import { useI18n } from "@/i18n/i18n";
import { IconButton } from "./Button";
import { ModalSurface } from "./ModalSurface";

/**
 * More to see or choose without leaving the page: from the side on a desk (`centre` for a short choice), from below on
 * a phone. Escape, the close button and a press beside it close it, and focus goes back to what opened it.
 */
export function Sheet({ title, children, onClose, place = "side", foot }: {
  title: string; children: ReactNode; onClose: () => void; place?: "side" | "centre";
  /** Stays in sight while the rest scrolls: the button that finishes. */
  foot?: ReactNode;
}) {
  const { t } = useI18n();
  const body = useRef<HTMLDivElement>(null);
  // Long words alone are scrolled with the keys only when the focus can stand on them; where there is something to
  // press inside, one more stop would only be in the way.
  useLayoutEffect(() => {
    const box = body.current!;
    if (box.scrollHeight > box.clientHeight && box.querySelector("a[href], button, input, select, textarea, [tabindex]") === null) box.tabIndex = 0;
    else box.removeAttribute("tabindex");
  });
  return (
    <ModalSurface className={`sheet sheet--${place}`} title={title} onClose={onClose}>
      <header className="sheet__head">
        <h2 className="sheet__title" dir="auto">{title}</h2>
        <IconButton icon="close" label={t("common.close")} onClick={onClose} />
      </header>
      <div ref={body} className="sheet__body">{children}</div>
      {foot && <div className="sheet__foot">{foot}</div>}
    </ModalSurface>
  );
}
