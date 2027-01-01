import { useId, useRef, useState } from "react";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { PasswordField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { fieldOf } from "./accountProblem";

/**
 * A new password, for oneself or, as an account manager, for somebody else. Whoever asks proves who they are with their
 * own password first, also when it is about another account.
 */
export function PasswordDialog({ account, onClose, onSaved }: { account: Account; onClose: () => void; onSaved?: () => void }) {
  const { t, errorText } = useI18n();
  const { account: me, accounts, refresh } = useAccounts();
  const own = account.id === me.id;
  const form = useId(), why = useId();
  const fields = useRef<HTMLFormElement>(null);
  const [current, setCurrent] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: ReturnType<typeof fieldOf>; text: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const path = `/api/profiles/${encodeURIComponent(account.id)}/password`;
  const proof = me.is_protected ? { current_password: current } : {};

  const run = async (change: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await change();
      await refresh();
      toast.success(done);
      onSaved?.();
      onClose();
    } catch (error) {
      const field = fieldOf(error);
      setProblem({ field, text: errorText(error) });
      fields.current?.querySelector<HTMLInputElement>(`[data-field=${field}]`)?.focus();
      setBusy(false);
    }
  };
  const said = (field: ReturnType<typeof fieldOf>) => (problem?.field === field ? problem.text : null);
  const proofField = me.is_protected && (
    <PasswordField label={t(own ? "account.pass.current" : "account.pass.yours")} autoComplete="current-password" autoFocus required
                   value={current} onChange={setCurrent} problem={said("current")} data-field="current" />
  );
  const elsewhere = problem !== null && problem.field !== "current" && problem.field !== "password" && <Notice kind="problem">{problem.text}</Notice>;

  if (removing) {
    return (
      <ConfirmDialog title={t("account.pass.remove")} body={t("account.pass.removeWhy")} confirmLabel={t("account.pass.remove")} danger busy={busy}
                     onCancel={() => { setRemoving(false); setProblem(null); }}
                     onConfirm={() => void run(() => api.delete(path, proof), t("account.pass.removed"))}>
        {elsewhere}{proofField}
      </ConfirmDialog>
    );
  }
  // A manager keeps a password while others have an account here too.
  const mayRemove = own && me.is_protected && !(me.is_manager && accounts.length > 1);
  return (
    <Dialog title={own ? t(me.is_protected ? "account.pass.change" : "account.pass.set") : t("account.pass.for", { name: account.name })}
            describedBy={why} onClose={onClose} actions={<>
      {mayRemove && <Button variant="ghost" className="dialog__aside" onClick={() => { setRemoving(true); setProblem(null); }}>{t("account.pass.remove")}</Button>}
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button type="submit" form={form} variant="primary" busy={busy}>{t("account.look.save")}</Button>
    </>}>
      <p className="dialog__body" id={why}>{own ? t(me.is_protected ? "account.pass.others" : "account.withPassword.on") : t("account.pass.forWhy", { name: account.name })}</p>
      <form id={form} ref={fields} className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void run(() => api.put(path, { ...proof, new_password: secret }), own ? t("account.pass.saved") : t("account.pass.forSaved", { name: account.name }));
      }}>
        {elsewhere}
        {/* Lets a password manager file it under the right person. */}
        <input type="text" name="username" autoComplete="username" value={account.name} readOnly hidden />
        {proofField}
        <PasswordField label={t("account.newPassword")} hint={t("account.newPasswordHint")} autoComplete="new-password" autoFocus={!me.is_protected}
                       required minLength={6} maxLength={200} value={secret} onChange={setSecret} problem={said("password")} data-field="password" />
      </form>
    </Dialog>
  );
}
