import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { useAccounts } from "@/app/accounts";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";

export type RemovalSummary = {
  work_id: string;
  files: number;
  bytes: number;
  has_progress: boolean;
  is_followed: boolean;
};

/**
 * Removing a work from the Shelf (Master §22, §47, §23 / INV-10).
 *
 * The reader decides with the facts in front of them: how many files there are and how much room they take, whether
 * reading progress exists, whether the work is followed. Keeping the files and deleting them are two separate,
 * explicitly named actions, never a checkbox on a single "OK". The files are everybody's, so only a manager is asked
 * about them; for anybody else they simply stay.
 */
export function RemoveFromShelf({ title, summary, onKeep, onDelete, onCancel }: {
  title: string;
  summary: RemovalSummary;
  onKeep: () => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const { t, tn } = useI18n();
  const { account } = useAccounts();
  const mayDelete = summary.files > 0 && account.is_manager;
  const stays = [
    summary.files > 0 && tn("shelf.remove.files", summary.files, { size: isolate(bytes(summary.bytes)) }),
    summary.has_progress && t("shelf.remove.progress"),
    summary.is_followed && t("shelf.remove.follow"),
  ].filter((line) => line !== false);
  return (
    <Dialog title={t("shelf.remove.title")} onClose={onCancel} actions={<>
      <Button onClick={onCancel}>{t("common.cancel")}</Button>
      {mayDelete && <Button variant="danger" onClick={onDelete}>{t("shelf.remove.delete")}</Button>}
      <Button variant="primary" onClick={onKeep}>{t(mayDelete ? "shelf.remove.keep" : "shelf.remove.confirm")}</Button>
    </>}>
      <p className="dialog__body">{t("shelf.remove.lede", { title: isolate(title) })}</p>
      {stays.length > 0 && <ul className="shelf__stays">{stays.map((line) => <li key={line}>{line}</li>)}</ul>}
    </Dialog>
  );
}
