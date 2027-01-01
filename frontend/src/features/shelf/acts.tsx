import { useEffect, useRef, useState } from "react";

import { api } from "@/api/client";
import { toast } from "@/components/Toast";
import { type Deleted, useFileDeletion } from "@/features/files/useFileDeletion";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import type { Entry } from "./choice";
import { RemoveFromShelf, type RemovalSummary } from "./RemoveFromShelf";
import { ShelvesPicker } from "./ShelvesPicker";

export type Act = { kind: "seen" | "add" | "favorite" | "pin" | "finish" | "shelves" | "deleteFiles" | "remove"; entry: Entry };

/** Does what was chosen in a card's menu, and asks first where something would be lost. `onDone`: the shelf has changed. */
export function Acts({ act, onClose, onDone }: { act: Act; onClose: () => void; onDone: () => void }) {
  const { t, tn, errorText } = useI18n();
  const { kind, entry } = act;
  const [removal, setRemoval] = useState<RemovalSummary | null>(null);
  const deletion = useFileDeletion(onDone);

  const run = async (call: () => Promise<unknown>, said?: string) => {
    try {
      await call();
      if (said) toast.success(said);
      onDone();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      onClose();
    }
  };
  const flag = (body: Record<string, boolean>, said: string) => run(() => api.post(`/api/shelf/${entry.work_id}`, body), said);
  const remove = (deleteFiles: boolean) => run(() => api.delete(`/api/shelf/${entry.work_id}?delete_files=${deleteFiles}`), t("shelf.removed"));

  const begin = async () => {
    if (kind === "seen") return run(() => api.post(`/api/follows/${entry.work_id}/seen`));
    if (kind === "add") return flag({}, t("shelf.done.added"));
    if (kind === "favorite") return flag({ favorite: !entry.is_favorite }, t(entry.is_favorite ? "shelf.done.unfavorite" : "shelf.done.favorite"));
    if (kind === "pin") return flag({ pinned: !entry.is_pinned }, t(entry.is_pinned ? "shelf.done.unpin" : "shelf.done.pin"));
    if (kind === "finish") return flag({ completed: entry.completed_at === null }, t(entry.completed_at ? "shelf.done.unfinish" : "shelf.done.finish"));
    if (kind === "deleteFiles") return deletion.ask({
      title: t("files.delete.workTitle", { title: entry.title }),
      body: tn("files.delete.workBody", entry.downloaded_units ?? 0, { size: isolate(bytes(entry.total_bytes)) }),
      run: () => api.delete<Deleted>(`/api/works/${entry.work_id}/files`),
    });
    if (kind === "remove") {
      // The same removal a work's own page offers, with the same facts; nothing to lose needs no question.
      try {
        const summary = await api.get<RemovalSummary>(`/api/shelf/${entry.work_id}/removal-summary`);
        if (summary.files === 0 && !summary.has_progress) await remove(false);
        else setRemoval(summary);
      } catch (error) {
        toast.error(errorText(error));
        onClose();
      }
    }
  };
  const begun = useRef<Act | null>(null);
  useEffect(() => {
    if (begun.current === act) return;                     // React runs this twice in development; it must act once
    begun.current = act;
    void begin();
  });
  // A question about files that was answered either way is over.
  const asking = useRef(false);
  useEffect(() => {
    if (asking.current && deletion.dialog === null) onClose();
    asking.current = deletion.dialog !== null;
  });

  return <>
    {kind === "shelves" && <ShelvesPicker workId={entry.work_id} title={entry.title} onClose={onClose} />}
    {deletion.dialog}
    {removal !== null && (
      <RemoveFromShelf title={entry.title} summary={removal} onKeep={() => void remove(false)} onDelete={() => void remove(true)} onCancel={onClose} />
    )}
  </>;
}
