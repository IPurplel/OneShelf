import { useState } from "react";

import { api } from "@/api/client";
import type { ShelfEntry, ShelfResponse } from "@/api/types";
import { useResource } from "@/api/useApi";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SearchField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";

const SHOWN = 30;

/** Two works that are really one: the other one's sources, chapters and progress move here. For managers. */
export function MergeWork({ workId, title, onClose, onMerged }: { workId: string; title: string; onClose: () => void; onMerged: () => void }) {
  const { t, errorText } = useI18n();
  const { data, error } = useResource<ShelfResponse>("/api/shelf", { view: "all" });
  const [words, setWords] = useState("");
  const [other, setOther] = useState<ShelfEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const wanted = words.trim().toLocaleLowerCase();
  const found = (data?.entries ?? []).filter((entry) => entry.work_id !== workId && entry.title.toLocaleLowerCase().includes(wanted)).slice(0, SHOWN);
  const merge = async () => {
    setBusy(true);
    try {
      await api.post("/api/mappings/merge", { work_id: workId, other_work_id: other!.work_id });
      toast.success(t("work.merge.done"));
      onMerged();
      onClose();
    } catch (problem) {
      toast.error(errorText(problem));
      setOther(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t("work.merge.title")} onClose={onClose}>
      <p className="work__quiet">{t("work.merge.help", { title })}</p>
      <SearchField label={t("work.merge.search")} value={words} onChange={setWords} />
      {error !== null && <Notice kind="problem"><p>{error}</p></Notice>}
      {data === null && error === null && <Skeleton shape="rows" />}
      {data !== null && found.length === 0 && <p className="work__quiet">{t("work.merge.none")}</p>}
      <ul className="merge__list">
        {found.map((entry) => <li key={entry.work_id}><button type="button" className="merge__work" onClick={() => setOther(entry)}><bdi>{entry.title}</bdi></button></li>)}
      </ul>
      {other !== null && <ConfirmDialog title={t("work.merge.confirmTitle", { other: other.title, title })} body={t("work.merge.body", { other: other.title })}
                                        confirmLabel={t("work.merge.confirm")} busy={busy} onCancel={() => setOther(null)} onConfirm={() => void merge()} />}
    </Sheet>
  );
}
