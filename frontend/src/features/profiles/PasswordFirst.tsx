import { useId, useState } from "react";

import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { PasswordField } from "@/components/Field";
import { useI18n } from "@/i18n/i18n";

/**
 * An account manager without a password, while others have accounts here too: nothing of theirs may be changed before it
 * has one. It stands above the page, so what was being done is still there and goes on afterwards.
 */
export function PasswordFirst({ account, onDone }: { account: Account; onDone: (set: boolean) => void }) {
  const { t, errorText } = useI18n();
  const form = useId(), why = useId();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api.put(`/api/profiles/${encodeURIComponent(account.id)}/password`, { new_password: password });
      onDone(true);
    } catch (error) {
      setProblem(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t("account.passwordFirst.title")} describedBy={why} onClose={() => onDone(false)} actions={<>
      <Button onClick={() => onDone(false)}>{t("account.passwordFirst.later")}</Button>
      <Button type="submit" form={form} variant="primary" busy={busy}>{t("account.passwordFirst.save")}</Button>
    </>}>
      <p className="dialog__body" id={why}>{t("account.passwordFirst.why")}</p>
      <form id={form} onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
        <input type="text" name="username" autoComplete="username" value={account.name} readOnly hidden />
        <PasswordField label={t("account.newPassword")} autoComplete="new-password" autoFocus required minLength={6} maxLength={200}
                       hint={t("account.newPasswordHint")} value={password} onChange={setPassword} problem={problem} />
      </form>
    </Dialog>
  );
}
