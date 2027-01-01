import { useState } from "react";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { useResource } from "@/api/useApi";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PasswordField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { page } from "@/lib/page";
import { fieldOf } from "./accountProblem";

type Summary = { works: number; quotes: number; notes: number; shelves: number };

/** What goes for good is counted out before it goes; the files in the library are never part of it. */
export function DeleteAccount({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t, tn, errorText } = useI18n();
  const { account: me, refresh } = useAccounts();
  const own = account.id === me.id;
  const path = `/api/profiles/${encodeURIComponent(account.id)}`;
  const { data, error } = useResource<Summary>(`${path}/deletion-summary`);
  const [current, setCurrent] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: ReturnType<typeof fieldOf>; text: string } | null>(null);

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api.delete(path, me.is_protected ? { current_password: current } : {});
      if (own) { page.goHome(); return; }
      await refresh();
      toast.success(t("account.delete.done", { name: account.name }));
      onClose();
    } catch (refused) {
      setProblem({ field: fieldOf(refused), text: errorText(refused) });
      setBusy(false);
    }
  };
  const lost = data === null ? [] : (["works", "quotes", "notes", "shelves"] as const).filter((what) => data[what] > 0)
    .map((what) => tn(`account.delete.${what}`, data[what]));
  return (
    <ConfirmDialog title={own ? t("account.delete.own") : t("account.delete.title", { name: account.name })} danger
                   body={data !== null && lost.length === 0 ? t("account.delete.nothing") : t("account.delete.gone")}
                   confirmLabel={t("account.delete")} busy={busy} onCancel={onClose} onConfirm={() => void remove()}>
      {data === null && error === null && <Skeleton count={2} />}
      {error !== null && <Notice kind="problem">{error}</Notice>}
      {lost.length > 0 && <ul className="lost">{lost.map((each) => <li key={each}>{each}</li>)}</ul>}
      <p className="dialog__body">{t("account.delete.stays")}</p>
      {problem !== null && problem.field !== "current" && <Notice kind="problem">{problem.text}</Notice>}
      {me.is_protected && (
        <PasswordField label={t(own ? "account.pass.current" : "account.pass.yours")} autoComplete="current-password" required
                       value={current} onChange={setCurrent} problem={problem?.field === "current" ? problem.text : null} />
      )}
    </ConfirmDialog>
  );
}
