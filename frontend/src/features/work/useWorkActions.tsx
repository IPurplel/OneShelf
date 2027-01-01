import { type ReactNode, useEffect, useRef, useState } from "react";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import type { Track, WorkDetails } from "@/api/types";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { toast } from "@/components/Toast";
import { type Deleted, useFileDeletion } from "@/features/files/useFileDeletion";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { downloadable } from "./tracks";

/** What goes and what stays, as the library says it. `others_with_it` is told to those who may delete files. */
type Summary = { files: number; bytes: number; has_progress: boolean; is_followed: boolean; others_with_it?: number | null };

/** What a person can change about a work, as it is now. */
type Facts = { onShelf: boolean; favorite: boolean; pinned: boolean; completed: boolean; following: boolean; autoDownload: boolean };

export type WorkActions = Facts & {
  setOnShelf: (on: boolean) => void;
  setFavorite: (on: boolean) => void;
  setPinned: (on: boolean) => void;
  setCompleted: (on: boolean) => void;
  setFollowing: (on: boolean) => void;
  setAutoDownload: (on: boolean) => void;
  deleteDownloads: () => void;
  /** Questions that are open right now. */
  dialogs: ReactNode;
};

/**
 * Everything the work page can do with its work apart from reading. A press shows at once and is taken back if the
 * library refuses; the library's next answer is the truth.
 */
export function useWorkActions(data: WorkDetails, track: Track | null, reload: () => void): WorkActions {
  const { t, tn, errorText } = useI18n();
  const { account } = useAccounts();
  const workId = data.work.id, title = data.work.title;
  const [pressed, setPressed] = useState<Partial<Facts>>({});
  useEffect(() => { setPressed({}); }, [data]);
  const facts: Facts = {
    onShelf: data.shelf.on_shelf, favorite: data.shelf.favorite, pinned: data.shelf.pinned, completed: data.shelf.completed,
    following: track !== null && data.follow.following && data.follow.track_id === track.id,
    autoDownload: Boolean(data.follow.auto_download), ...pressed,
  };
  const deletion = useFileDeletion(reload);
  const [leaving, setLeaving] = useState<Summary | null>(null);
  // An answer that comes after the person has gone on to another work, or changed their mind, asks them nothing.
  const wish = useRef(0);
  useEffect(() => () => { wish.current += 1; }, [workId]);

  /** Whether the library took it. */
  const change = async (next: Partial<Facts>, call: () => Promise<unknown>): Promise<boolean> => {
    setPressed((known) => ({ ...known, ...next }));
    try {
      await call();
      reload();
      return true;
    } catch (error) {
      setPressed({});
      toast.error(errorText(error));
      return false;
    }
  };
  const summary = () => api.get<Summary>(`/api/shelf/${workId}/removal-summary`);
  const question = (found: Summary) => [tn("files.delete.workBody", found.files, { size: isolate(bytes(found.bytes)) }),
    found.others_with_it ? tn("work.delete.others", found.others_with_it) : null].filter(Boolean).join(" ");
  const askDelete = (found: Summary) => deletion.ask({
    title: t("files.delete.workTitle", { title }), body: question(found), run: () => api.delete<Deleted>(`/api/works/${workId}/files`),
  });

  const leave = async (deleteFiles: boolean) => {
    setLeaving(null);
    await change({ onShelf: false }, async () => {
      // The count comes from the library's answer, never from the forecast: a file OneShelf refuses to touch is not
      // deleted, and claiming otherwise on a destructive path would be a lie (§47).
      const done = await api.delete<{ deleted_files?: number }>(`/api/shelf/${workId}?delete_files=${deleteFiles}`);
      toast.success(deleteFiles ? `${t("shelf.removed")} ${tn("shelf.filesDeleted", done?.deleted_files ?? 0)}` : t("shelf.removed"));
    });
  };
  const setAutoDownload = (on: boolean) => {
    if (track === null) return;
    void change({ autoDownload: on }, () => api.post(`/api/follows/${workId}/auto-download`, { enabled: on, language: track.language }));
  };
  const offerToDelete = async (mine: number) => {
    try {
      const found = await summary();
      if (wish.current === mine && found.files > 0) {
        toast.success(tn("work.finished.files", found.files, { size: isolate(bytes(found.bytes)) }),
                      { label: t("work.finished.delete"), onSelect: () => askDelete(found) });
      }
    } catch {
      // Only an offer, and "More" has the same thing.
    }
  };

  return {
    ...facts,
    setOnShelf: (on) => {
      if (on) { void change({ onShelf: true }, () => api.post(`/api/shelf/${workId}`)); return; }
      const mine = (wish.current += 1);
      // Asked only when there is something to lose (§22).
      void summary().then((found) => {
        if (wish.current !== mine) return;
        if (found.files === 0 && !found.has_progress) void leave(false);
        else setLeaving(found);
      }, (error: unknown) => toast.error(errorText(error)));
    },
    setFavorite: (on) => void change({ favorite: on }, () => api.post(`/api/shelf/${workId}`, { favorite: on })),
    setPinned: (on) => void change({ pinned: on }, () => api.post(`/api/shelf/${workId}`, { pinned: on })),
    setCompleted: (on) => {
      const mine = (wish.current += 1);
      void change({ completed: on }, () => api.post(`/api/shelf/${workId}`, { completed: on })).then((taken) => {
        // Finishing keeps the work, its place and its progress; deleting the files is only ever offered.
        if (taken && on && account.is_manager) void offerToDelete(mine);
      });
    },
    setFollowing: (on) => {
      if (track === null) return;
      const body = { language: track.language, source_id: track.source_id, track_id: track.id };
      if (on) {
        // The same language from another source: one follow moves, a second one would report every chapter twice.
        const moves = data.follow.following && data.follow.language === track.language;
        void change({ following: true }, () => api.post(`/api/follows/${workId}${moves ? "/preferred-source" : ""}`, body)).then((taken) => {
          if (taken) toast.success(t("work.notify.started"), downloadable(track) ? { label: t("work.notify.download"), onSelect: () => setAutoDownload(true) } : undefined);
        });
        return;
      }
      void change({ following: false, autoDownload: false }, async () => {
        const { undo_token } = await api.delete<{ undo_token: string }>(`/api/follows/${workId}?${new URLSearchParams({ language: track.language })}`);
        toast.success(t("work.notify.stopped"), { label: t("work.undo"), onSelect: () => {
          void change({ following: true }, () => api.post("/api/follows/undo", { undo_token }));
        } });
      });
    },
    setAutoDownload,
    deleteDownloads: () => void summary().then(askDelete, (error: unknown) => toast.error(errorText(error))),
    dialogs: <>
      {deletion.dialog}
      {leaving !== null && (
        <Dialog title={t("work.leave.title", { title })} onClose={() => setLeaving(null)} actions={<>
          <Button onClick={() => setLeaving(null)}>{t("common.cancel")}</Button>
          {leaving.files > 0 && account.is_manager && <Button variant="danger" onClick={() => void leave(true)}>{t("work.leave.withFiles")}</Button>}
          <Button variant="primary" onClick={() => void leave(false)}>{t(leaving.files > 0 ? "work.leave.keepFiles" : "work.leave.confirm")}</Button>
        </>}>
          <ul className="work__stays">
            {leaving.has_progress && <li>{t("work.leave.progress")}</li>}
            {leaving.is_followed && <li>{t("work.leave.follow")}</li>}
            {leaving.files > 0 && <li>{tn("shelf.remove.files", leaving.files, { size: isolate(bytes(leaving.bytes)) })}</li>}
            {leaving.files > 0 && account.is_manager && !!leaving.others_with_it && <li>{tn("work.delete.others", leaving.others_with_it)}</li>}
          </ul>
        </Dialog>
      )}
    </>,
  };
}
