import { api } from "@/api/client";
import type { Account } from "@/api/types";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { useI18n } from "@/i18n/i18n";
import { AccountForm, freeLook } from "./AccountForm";

/** Someone new makes their own account at "Who is reading?", and is in it at once. */
export function NewAccount({ accounts, managerPasswordRequired, onBack, onMade }: {
  accounts: readonly Account[]; managerPasswordRequired: boolean; onBack: () => void; onMade: () => void;
}) {
  const { t } = useI18n();
  const back = <Button onClick={onBack}>{t("account.new.back")}</Button>;
  return (
    <div className="who__new">
      <h1 className="who__title">{t("account.new.title")}</h1>
      {managerPasswordRequired ? (
        <Notice title={t("account.new.managerFirst.title")} action={back}><p>{t("account.new.managerFirst.why")}</p></Notice>
      ) : <>
        <p className="who__why">{t("account.new.why")}</p>
        <AccountForm start={freeLook(accounts)} password={{ off: t("account.withPassword.off") }} saveLabel={t("account.new.save")}
                     save={async (account) => { await api.post("/api/profiles", { ...account, remember: true }); onMade(); }}>
          {back}
        </AccountForm>
      </>}
    </div>
  );
}
