import { useState } from "react";

import type { Account } from "@/api/types";
import { useAccounts } from "@/app/accounts";
import { Button, LinkButton } from "@/components/Button";
import { PasswordDialog } from "@/features/profiles/PasswordDialog";
import { PasswordFirst } from "@/features/profiles/PasswordFirst";
import { Panel } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";

/** What a restore leaves to do, because passwords are in no backup. */
export type AccountsAnswer = { locked: { id: string; name: string }[]; manager_password_required: boolean };

/** After a restore: who cannot get in yet, and the button that changes it. Whoever has been helped leaves the list. */
export function AccountsAfter({ answer }: { answer: AccountsAnswer }) {
  const { t } = useI18n();
  const { account: me, accounts, refresh } = useAccounts();
  const [helped, setHelped] = useState<string[]>([]);
  const [open, setOpen] = useState<"own" | Account | null>(null);
  const openManager = answer.manager_password_required && !helped.includes(me.id);
  const own = openManager && me.is_manager && !me.is_protected;
  const locked = answer.locked.filter((each) => !helped.includes(each.id));
  if (!openManager && locked.length === 0) return null;
  return (
    <Panel title={t("backup.accounts")} help={t("backup.accounts.help")}>
      {openManager && <>
        <p>{t(own ? "backup.accounts.own" : "backup.accounts.manager")}</p>
        <div className="panel__actions">{own ? <Button variant="primary" onClick={() => setOpen("own")}>{t("backup.accounts.setOwn")}</Button> : <LinkButton to="/me">{t("backup.accounts.people")}</LinkButton>}</div>
      </>}
      {locked.length > 0 && (
        <ul className="rows">{locked.map((each) => {
          const account = accounts.find(({ id }) => id === each.id);
          return (
            <li key={each.id} className="rows__row">
              <div className="rows__words"><p className="rows__name"><bdi>{each.name || t("backup.accounts.unnamed")}</bdi></p><p className="rows__note">{t("backup.accounts.closed")}</p></div>
              <Button disabled={own || !account} aria-label={t("backup.accounts.setFor", { name: each.name || t("backup.accounts.unnamed") })} onClick={() => setOpen(account!)}>{t("backup.accounts.set")}</Button>
            </li>
          );
        })}</ul>
      )}
      {open === "own" && <PasswordFirst account={me} onDone={(set) => { setOpen(null); if (set) { setHelped([...helped, me.id]); void refresh(); } }} />}
      {open !== null && open !== "own" && <PasswordDialog account={open} onClose={() => setOpen(null)} onSaved={() => setHelped([...helped, open.id])} />}
    </Panel>
  );
}
