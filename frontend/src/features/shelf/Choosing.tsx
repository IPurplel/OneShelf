import { useState } from "react";

import { api } from "@/api/client";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Menu } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { type Deleted, useFileDeletion } from "@/features/files/useFileDeletion";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import type { Entry } from "./choice";
import "./more.css";

/** The library takes so many works in one request (`BatchBody` in backend `api/shelf.py`). */
const AT_ONCE = 200;

/** Doing one thing to several works: how many are chosen, and what can be done with them, in reach of the thumb. */
export function Choosing({ works, chosen, onChoose, onDone, mayDelete }: {
  works: readonly Entry[];
  chosen: ReadonlySet<string>;
  onChoose: (chosen: ReadonlySet<string> | null) => void;
  onDone: () => void;
  mayDelete: boolean;
}) {
  const { t, tn, errorText } = useI18n();
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const deletion = useFileDeletion(onDone);
  // What a filter has hidden since is not touched.
  const ids = works.filter((entry) => chosen.has(entry.work_id)).map((entry) => entry.work_id);
  const withFiles = works.filter((entry) => chosen.has(entry.work_id) && (entry.downloaded_units ?? 0) > 0);
  const none = ids.length === 0;

  const batch = async (action: string, of: readonly string[] = ids): Promise<Deleted> => {
    const done = { deleted_files: 0, freed_bytes: 0 };
    for (let at = 0; at < of.length; at += AT_ONCE) {
      const answer = await api.post<Partial<Deleted>>("/api/shelf/batch", { work_ids: of.slice(at, at + AT_ONCE), action });
      done.deleted_files += answer.deleted_files ?? 0;
      done.freed_bytes += answer.freed_bytes ?? 0;
    }
    return done;
  };
  const run = async (action: string, said: string) => {
    setBusy(true);
    try {
      await batch(action);
      toast.success(said);
      onDone();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
      setRemoving(false);
    }
  };
  const askDelete = () => deletion.ask({
    title: tn("files.delete.worksTitle", withFiles.length),
    body: t("files.delete.worksBody", { size: isolate(bytes(withFiles.reduce((sum, entry) => sum + entry.total_bytes, 0))) }),
    run: () => batch("delete_files", withFiles.map((entry) => entry.work_id)),
  });

  return <>
    <div className="choosing" role="toolbar" aria-label={t("shelf.batch.actions")}>
      <span className="choosing__count" role="status">{tn("shelf.batch.selected", ids.length)}</span>
      <Button variant="ghost" onClick={() => onChoose(ids.length === works.length ? new Set() : new Set(works.map((entry) => entry.work_id)))}>
        {t(ids.length === works.length ? "shelf.batch.selectNone" : "shelf.batch.selectAll")}
      </Button>
      <Button disabled={none} busy={busy} aria-haspopup="menu" aria-expanded={menu !== null}
              onClick={(event) => setMenu(menu === null ? event.currentTarget : null)}>{t("shelf.batch.action")}</Button>
      {menu && <Menu title={tn("shelf.batch.selected", ids.length)} anchor={menu} onClose={() => setMenu(null)} entries={[
        { label: t("shelf.act.favorite"), icon: "star", onSelect: () => void run("favorite", t("shelf.done.favorite")) },
        { label: t("shelf.act.unfavorite"), icon: "star", onSelect: () => void run("unfavorite", t("shelf.done.unfavorite")) },
        { label: t("shelf.act.finish"), icon: "clock", onSelect: () => void run("complete", t("shelf.done.finish")) },
        { label: t("shelf.act.unfinish"), icon: "clock", onSelect: () => void run("uncomplete", t("shelf.done.unfinish")) },
        "rule",
        ...(mayDelete ? [{ label: t("files.delete.workAction"), icon: "trash", danger: true, disabled: withFiles.length === 0, onSelect: askDelete } as const] : []),
        { label: t("shelf.remove.action"), icon: "close", onSelect: () => setRemoving(true) },
      ]} />}
      <Button variant="ghost" onClick={() => onChoose(null)}>{t("shelf.batch.done")}</Button>
    </div>
    {deletion.dialog}
    {removing && (
      <ConfirmDialog danger busy={busy} title={tn("shelf.batch.removeTitle", ids.length)} body={t("shelf.batch.removeBody")} confirmLabel={t("shelf.remove.action")}
                     onCancel={() => setRemoving(false)} onConfirm={() => void run("remove", t("shelf.removed"))} />
    )}
  </>;
}
