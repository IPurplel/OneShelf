import { type FormEvent, useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button, IconButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { useI18n } from "@/i18n/i18n";
import "./more.css";

export type Tag = { id: string; name: string; color: string | null; work_count: number };

/** Your tags: make one, or delete one. They are put on a work on its own page. */
export function TagsSheet({ onClose, onGone }: { onClose: () => void; onGone: (id: string) => void }) {
  const { t, tn, errorText } = useI18n();
  const { data, error, reload } = useResource<{ tags: Tag[] }>("/api/tags");
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const act = async (call: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await call();
      after();
      reload();
    } catch (failure) {
      setProblem(errorText(failure));
    } finally {
      setBusy(false);
      setDeleting(null);
    }
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() !== "") void act(() => api.post("/api/tags", { name: name.trim() }), () => setName(""));
  };

  // One question at a time: it stands in place of the list, and the list is there again after it.
  if (deleting !== null) {
    return (
      <ConfirmDialog danger busy={busy} title={t("tags.deleteTitle", { name: deleting.name })} body={tn("tags.deleteBody", deleting.work_count)}
                     confirmLabel={t("tags.delete")} onCancel={() => setDeleting(null)}
                     onConfirm={() => void act(() => api.delete(`/api/tags/${deleting.id}`), () => onGone(deleting.id))} />
    );
  }
  return (
    <Sheet title={t("tags.title")} onClose={onClose}>
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error}</Notice>}
      {data === null && error === null && <Skeleton shape="rows" />}
      {data?.tags.length === 0 && <p className="cards__meta">{t("tags.empty")}</p>}
      {data !== null && data.tags.length > 0 && (
        <ul className="shelf__tags" role="list">
          {data.tags.map((tag) => (
            <li key={tag.id}>
              <span className="shelf__tagname"><bdi>{tag.name}</bdi></span>
              <span className="cards__meta">{tn("shelves.count", tag.work_count)}</span>
              <IconButton icon="trash" size={20} label={t("tags.deleteOne", { name: tag.name })} onClick={() => setDeleting(tag)} />
            </li>
          ))}
        </ul>
      )}
      <form className="shelf__new" onSubmit={create}>
        <TextField label={t("tags.create")} value={name} onChange={setName} problem={problem} maxLength={60} />
        <Button type="submit" busy={busy}>{t("tags.add")}</Button>
      </form>
    </Sheet>
  );
}
