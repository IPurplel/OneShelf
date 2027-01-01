import { useState } from "react";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { useResource } from "@/api/useApi";
import { AccountBook } from "@/components/AccountBook";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { MenuButton, type MenuEntry } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { AccountForm, freeLook } from "./AccountForm";
import { DeleteAccount } from "./DeleteAccount";
import { NameFirst } from "./FirstStart";
import { PasswordDialog } from "./PasswordDialog";
import { PasswordFirst } from "./PasswordFirst";

type Open = { what: "password" | "delete" | "manager"; who: Account }
  | { what: "add" } | null;

/** Everybody who has an account here, for the people who look after them. */
export function People() {
  const { t, number, errorText } = useI18n();
  const { account: me, accounts, canCreate, setupRequired, managerPasswordRequired, refresh } = useAccounts();
  const { data: rules, reload } = useResource<{ open_sign_up: boolean }>("/api/profiles/settings");
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => { setOpen(null); setProblem(null); };

  // Before somebody joins, the first account has a name and its manager a password. Each step leads on to the next.
  const step = open?.what !== "add" ? null : setupRequired ? "name" : managerPasswordRequired && !me.is_protected ? "password" : "new";
  const setManager = async (who: Account, is_manager: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.patch(`/api/profiles/${encodeURIComponent(who.id)}`, { is_manager });
      await refresh();
      toast.success(t("people.changed"));
      setOpen(null);
    } catch (error) {
      if (is_manager) setProblem(errorText(error));
      else toast.error(errorText(error));
    }
    setBusy(false);
  };
  const openSignUp = async (open_sign_up: boolean) => {
    try {
      await api.put("/api/profiles/settings", { open_sign_up });
    } catch (error) {
      toast.error(errorText(error));
    }
    reload();
  };
  const about = (who: Account) => t(who.id === me.id ? (who.is_manager ? "people.youManager" : "people.you")
    : who.is_manager ? (who.is_protected ? "people.manager" : "people.managerOpen") : who.is_protected ? "people.hasPassword" : "people.noPassword");
  const entries = (who: Account): MenuEntry[] => [
    { label: t("people.newPassword"), icon: "lock", onSelect: () => setOpen({ what: "password", who }) },
    who.is_manager ? { label: t("people.takeManager"), icon: "people", onSelect: () => void setManager(who, false) }
      : { label: t("people.makeManager"), icon: "people", onSelect: () => setOpen({ what: "manager", who }) },
    "rule",
    { label: t("account.delete"), icon: "trash", danger: true, onSelect: () => setOpen({ what: "delete", who }) },
  ];

  return (
    <section className="paper" aria-labelledby="people-title">
      <div className="paper__head">
        <h2 id="people-title">{t("people.title")}</h2>
        {canCreate && <Button icon="plus" onClick={() => setOpen({ what: "add" })}>{t("people.add")}</Button>}
      </div>
      {accounts.length === 1 && <p className="people__note">{t("people.alone")}</p>}
      {!canCreate && <p className="people__note">{t("people.full", { count: number(accounts.length) })}</p>}
      {accounts.length > 1 && (
        <ul className="people">
          {accounts.map((each) => (
            <li key={each.id} className="people__row">
              <AccountBook icon={each.icon} color={each.color} />
              <span className="people__who">
                <span className="people__name"><bdi>{each.name || t("account.unnamed")}</bdi></span>
                <span className="people__note">{about(each)}</span>
              </span>
              {each.id !== me.id && (
                <MenuButton label={t("people.more", { name: each.name })} title={each.name} entries={entries(each)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {accounts.length > 1 && rules !== null && <Switch label={t("people.open")} hint={t("people.openHint")} on={rules.open_sign_up} onChange={(on) => void openSignUp(on)} />}

      {open?.what === "password" && <PasswordDialog account={open.who} onClose={close} />}
      {open?.what === "delete" && <DeleteAccount account={open.who} onClose={close} />}
      {open?.what === "manager" && (open.who.is_protected ? (
        <ConfirmDialog title={t("people.makeManager.title", { name: open.who.name })} body={t("people.makeManager.why")} confirmLabel={t("people.makeManager")}
                       busy={busy} onCancel={close} onConfirm={() => void setManager(open.who, true)}>
          {problem !== null && <Notice kind="problem">{problem}</Notice>}
        </ConfirmDialog>
      ) : (
        <ConfirmDialog title={t("people.makeManager.title", { name: open.who.name })} body={t("people.makeManager.needsPassword", { name: open.who.name })}
                       confirmLabel={t("people.newPassword")} onCancel={close} onConfirm={() => setOpen({ what: "password", who: open.who })} />
      ))}
      {step === "name" && <NameFirst account={me} alone={false} onNamed={refresh} onClose={close} />}
      {step === "password" && <PasswordFirst account={me} onDone={(set) => { if (set) void refresh(); else close(); }} />}
      {step === "new" && (
        <Dialog title={t("people.add")} wide onClose={close}>
          <AccountForm start={freeLook(accounts)} password={{ off: t("account.withPassword.off") }} saveLabel={t("account.new.save")} save={async (account) => {
            await api.post("/api/profiles", { ...account, stay: true });
            await refresh();
            toast.success(t("people.added", { name: account.name }));
            close();
          }}>
            <Button onClick={close}>{t("common.cancel")}</Button>
          </AccountForm>
        </Dialog>
      )}
    </section>
  );
}
