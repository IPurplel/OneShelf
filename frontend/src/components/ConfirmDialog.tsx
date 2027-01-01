import { useId, useRef, type ReactNode } from "react";

import { useI18n } from "@/i18n/i18n";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

/**
 * Before something that cannot be taken back: it says exactly what goes and what stays, and the button repeats the
 * action. It is never a bare "are you sure?". When it is dangerous, focus starts on the way out.
 */
export function ConfirmDialog({ title, body, confirmLabel, keepLabel, onConfirm, onCancel, children, danger = false, busy = false }: {
  title: string;
  body: string;
  confirmLabel: string;
  /** The way out, where "Cancel" could be read as the action itself. */
  keepLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
  danger?: boolean;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const bodyId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog title={title} onClose={onCancel} describedBy={bodyId} initialFocus={danger ? cancel : undefined}
            actions={<>
              <Button ref={cancel} onClick={onCancel}>{keepLabel ?? t("common.cancel")}</Button>
              <Button variant={danger ? "danger" : "primary"} busy={busy} onClick={onConfirm}>{confirmLabel}</Button>
            </>}>
      <p className="dialog__body" id={bodyId}>{body}</p>
      {children}
    </Dialog>
  );
}
