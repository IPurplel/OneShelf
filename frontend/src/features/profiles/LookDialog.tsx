import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { AccountForm } from "./AccountForm";

/** One's own name and book. */
export function LookDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { account, refresh } = useAccounts();
  return (
    <Dialog title={t("account.look.title")} wide onClose={onClose}>
      <AccountForm start={{ name: account.name, icon: account.icon, color: account.color }} saveLabel={t("account.look.save")} save={async (look) => {
        await api.patch(`/api/profiles/${encodeURIComponent(account.id)}`, look);
        await refresh();
        toast.success(t("account.look.saved"));
        onClose();
      }}>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
      </AccountForm>
    </Dialog>
  );
}
