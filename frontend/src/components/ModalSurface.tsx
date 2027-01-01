import { useLayoutEffect, useRef } from "react";
import type { MouseEvent, ReactNode, RefObject } from "react";

/** A press beside the panel, on the dimmed page: the panel's own padding also belongs to the dialog, so the place decides. */
function beside(event: MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

/**
 * Native modality makes the background inert; lifecycle and keyboard behavior are shared.
 * The ground of Sheet, Dialog and the phone's Menu: use those.
 */
export function ModalSurface({ title, className, children, onClose, describedBy, initialFocus }: {
  title: string; className: string; children: ReactNode; onClose: () => void;
  /** The id of the text that explains the dialog, read out with its name. */
  describedBy?: string;
  /** Where focus starts; for a destructive question, the safe answer. */
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  // A press that starts inside (selecting text) and ends outside does not mean "away with it".
  const pressedBeside = useRef(false);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);

  useLayoutEffect(() => {
    const dialog = panel.current!;
    const opener = document.activeElement;
    dialog.showModal();
    // React focuses an `autoFocus` field while the dialog is still closed, where that does nothing, so it is asked for again.
    (initialFocus?.current ?? dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);                                       // eslint-disable-line react-hooks/exhaustive-deps

  return <dialog ref={panel} className={`modal ${className}`} aria-label={title} aria-modal="true" tabIndex={-1}
    aria-describedby={describedBy}
    onCancel={event => { event.preventDefault(); close.current(); }}
    onMouseDown={event => { pressedBeside.current = beside(event); }}
    onClick={event => { if (pressedBeside.current && beside(event)) close.current(); }}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
      }
      if (event.key !== "Tab") return;
      const dialog = event.currentTarget;
      const controls = [...dialog.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [tabindex]',
      )].filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
      const tabbable = controls.filter(element => {
        if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name) return true;
        const group = controls.filter((candidate): candidate is HTMLInputElement =>
          candidate instanceof HTMLInputElement && candidate.type === "radio" && candidate.name === element.name
          && candidate.form === element.form);
        return element === (group.find(candidate => candidate.checked) ?? group[0]);
      });
      const first = tabbable[0] ?? dialog;
      const last = tabbable.at(-1) ?? dialog;
      if (tabbable.length === 0 || (event.shiftKey && (document.activeElement === first || document.activeElement === dialog))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }}>
    {children}
  </dialog>;
}
