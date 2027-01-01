import { useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { Panel, Waiting } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { AccountsAfter, type AccountsAnswer } from "./AccountsAfter";
import { RestoreDialog } from "./RestoreDialog";

export type Backup = { id: string; kind: "library" | "full"; created_at: string; verified_at: string | null; size_bytes: number; present: boolean };
type Backups = {
  backups: Backup[]; due: boolean;
  /** Null in a container: there it is the folder its installation gives to backups. */
  folder?: string | null;
  location_warning: { same_device_as_library: boolean } | null;
};

/** Copies of the library: what there is, making one, and bringing one back. */
export function BackupPanel() {
  const { t, date, errorText } = useI18n();
  const { data, error, loading, reload } = useResource<Backups>("/api/backups");
  const [making, setMaking] = useState<Backup["kind"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [accounts, setAccounts] = useState<AccountsAnswer | null>(null);

  const make = async (kind: Backup["kind"]) => {
    setMaking(kind);
    setProblem(null);
    try {
      await api.post("/api/backups", { kind });
      toast.success(t("backup.made"));
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setMaking(null);
    reload();
  };

  return <>
    {accounts && <AccountsAfter answer={accounts} />}
    <Panel title={t("backup.make")} help={t("backup.make.help")}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      <div className="panel__actions">
        <Button variant="primary" busy={making === "library"} disabled={data === null || making !== null} onClick={() => void make("library")}>{t("backup.makeLibrary")}</Button>
        <Button busy={making === "full"} disabled={data === null || making !== null} onClick={() => void make("full")}>{t("backup.makeFull")}</Button>
      </div>
    </Panel>
    <Panel title={t("backup.title")}>
      {data?.location_warning?.same_device_as_library && <Notice>{t("backup.sameDeviceWarning")}</Notice>}
      {data !== null && data.backups.length > 0 && <div>
        <p>{t(data.folder ? "backup.where" : "backup.where.installed")} <bdi className="literal-path" dir="ltr">{data.folder ?? "volumes/backups"}</bdi></p>
        {!data.folder && <p className="panel__help">{t("backup.where.configured")}</p>}
        <p className="panel__help">{t("backup.where.copy")}</p>
      </div>}
      {data?.due && <p>{t("backup.due")}</p>}
      {data === null ? <Waiting error={error} retry={reload} /> : data.backups.length === 0 ? <p className="panel__help">{t("backup.none")}</p> : (
        <ul className="rows">{data.backups.map((backup) => (
          <li key={backup.id} className="rows__row">
            <div className="rows__words">
              <p className="rows__name">{date(backup.created_at, { dateStyle: "long", timeStyle: "short" })}</p>
              <p className="rows__note">{t(`backup.kind.${backup.kind}`)}{backup.present && <> ({isolate(bytes(backup.size_bytes))})</>}</p>
              {!backup.present ? <p className="rows__bad">{t("backup.missing")}</p> : backup.verified_at === null && <p className="rows__bad">{t("backup.unverified")}</p>}
            </div>
            {backup.present && <Button disabled={loading} onClick={() => setRestoring(backup)}>{t("backup.restore")}</Button>}
          </li>
        ))}</ul>
      )}
    </Panel>
    {restoring && <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} onDone={(answer) => { setRestoring(null); setAccounts(answer); reload(); }} />}
  </>;
}
