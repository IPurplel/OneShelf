import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { useResource } from "@/api/useApi";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { useI18n } from "@/i18n/i18n";
import { AccountForm } from "./AccountForm";

/** The first account gets its name, and with it the person who looks after this OneShelf. */
function NameForm({ account, alone, onNamed, onLater }: { account: Account; alone: boolean; onNamed: () => Promise<void>; onLater: () => void }) {
  const { t } = useI18n();
  return (
    <AccountForm start={{ name: account.name, icon: account.icon, color: account.color }} saveLabel={t("account.first.save")}
                 password={account.is_protected ? undefined : { off: t(alone ? "account.withPassword.alone" : "account.withPassword.off") }}
                 save={async (named) => { await api.post("/api/profiles/setup", { ...named, remember: true }); await onNamed(); }}>
      <Button onClick={onLater}>{t("account.passwordFirst.later")}</Button>
    </AccountForm>
  );
}

/** The first start after accounts came: one page, once, and nothing is different for who leaves it. */
export function FirstStart({ account, alone, onNamed, onLater }: {
  account: Account; alone: boolean; onNamed: () => Promise<void>; onLater: () => void;
}) {
  const { t } = useI18n();
  // "Your library stays as it is" means nothing to somebody who has none yet. The words wait for the answer.
  const { data, error } = useResource<{ recently_added?: unknown[] }>("/api/home");
  const fresh = data?.recently_added?.length === 0;
  if (data === null && error === null) return <main className="who" aria-busy="true" />;
  return (
    <main className="who who--form">
      <p className="brand"><Brand /></p>
      <div className="who__new">
        <h1 className="who__title">{t(fresh ? "account.first.welcome" : "account.first.title")}</h1>
        <p className="who__why">{t(fresh ? "account.first.welcomeWhy" : "account.first.why")}</p>
        <NameForm account={account} alone={alone} onNamed={onNamed} onLater={onLater} />
      </div>
    </main>
  );
}

/** The same later, from the account page. */
export function NameFirst({ account, alone, onNamed, onClose }: {
  account: Account; alone: boolean; onNamed: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog title={t("account.first.open")} wide onClose={onClose}>
      <NameForm account={account} alone={alone} onNamed={onNamed} onLater={onClose} />
    </Dialog>
  );
}
