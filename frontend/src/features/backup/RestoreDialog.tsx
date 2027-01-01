import { useEffect, useRef, useState } from "react";

import { api } from "@/api/client";
import { useAccounts } from "@/app/accounts";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { Switch } from "@/components/Switch";
import { toast } from "@/components/Toast";
import { Choice } from "@/features/settings/Choice";
import { explain } from "@/features/sources/permissions";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import type { AccountsAnswer } from "./AccountsAfter";
import type { Backup } from "./BackupPanel";

type Preflight = {
  ok: boolean; compatible: boolean; counts: Record<string, number>; space_needed: number;
  plugins: { id: string; installed: boolean; new_permissions: string[] }[];
};
/** What a person would miss. The library counts more tables than these, and they mean nothing outside it. */
const COUNTED = ["works", "reading_units", "assets", "shelf_entries", "reading_state", "reading_highlights", "reading_bookmarks"] as const;

/**
 * Bringing a copy back, in the order it is decided: what is in it, what that asks for, and whether it joins the library
 * of today or takes its place. Nothing is written before the last button.
 */
export function RestoreDialog({ backup, onClose, onDone }: { backup: Backup; onClose: () => void; onDone: (accounts: AccountsAnswer | null) => void }) {
  const { t, number, date, errorText } = useI18n();
  const { refresh } = useAccounts();
  const [found, setFound] = useState<Preflight | null>(null);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [allowed, setAllowed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let live = true;
    api.post<Preflight>("/api/restore/preflight", { backup_id: backup.id })
      .then((answer) => { if (live) setFound(answer); }, (failure) => { if (live) setProblem(errorText(failure)); });
    return () => { live = false; };
  }, [backup.id]);

  const asking = found?.plugins.filter((plugin) => plugin.installed && plugin.new_permissions.length > 0) ?? [];
  const absent = found?.plugins.filter((plugin) => !plugin.installed) ?? [];
  const restore = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const { accounts } = await api.post<{ accounts?: AccountsAnswer }>("/api/restore", {
        backup_id: backup.id, mode, ...(asking.length > 0 && { approve_new_permissions: true }),
      });
      await refresh();
      toast.success(t("backup.restored"));
      onDone(accounts ?? null);
    } catch (failure) {
      setProblem(errorText(failure));
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog wide title={t("backup.restoreTitle", { date: date(backup.created_at, { dateStyle: "long" }) })} onClose={() => { if (!busy) onClose(); }} actions={<>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      {found?.ok && <Button variant="primary" busy={busy} disabled={asking.length > 0 && !allowed} onClick={() => void restore()}>{t("backup.restore")}</Button>}
    </>}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      {found === null && problem === null && <Skeleton count={3} />}
      {found && !found.ok && <Notice kind="problem">{found.compatible ? t("backup.noSpace", { size: isolate(bytes(found.space_needed * 2)) }) : t("backup.tooNew")}</Notice>}
      {found && <>
        <h3>{t("backup.holds")}</h3>
        <dl className="details">
          {COUNTED.filter((what) => found.counts[what] !== undefined).map((what) => <div className="details__pair" key={what}><dt>{t(`backup.count.${what}`)}</dt><dd>{number(found.counts[what]!)}</dd></div>)}
        </dl>
        {absent.length > 0 && <Notice title={t("backup.absent")}>{t("backup.absent.help")} {absent.map((plugin) => <bdi key={plugin.id} className="literal-path restore__source">{plugin.id}</bdi>)}</Notice>}
      </>}
      {found?.ok && <>
        {asking.length > 0 && (
          <section className="stack">
            <h3>{t("backup.newPermissions")}</h3>
            {asking.map((plugin) => (
              <div key={plugin.id}>
                <p><bdi className="literal-path">{plugin.id}</bdi></p>
                <ul className="restore__asks">{plugin.new_permissions.map((permission) => <li key={permission}>{explain(permission, t)}</li>)}</ul>
              </div>
            ))}
            <Switch label={t("backup.allow")} on={allowed} disabled={busy} onChange={setAllowed} />
          </section>
        )}
        <Choice label={t("backup.how")} value={mode} disabled={busy} onChange={setMode}
                options={(["merge", "replace"] as const).map((value) => ({ value, label: t(`backup.mode.${value}`), hint: t(`backup.mode.${value}Help`) }))} />
      </>}
    </Dialog>
  );
}
