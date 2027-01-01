import { useEffect, useState } from "react";

import { api } from "@/api/client";
import type { Notification, NotificationsResponse } from "@/api/types";
import { useResource } from "@/api/useApi";
import { useAccounts } from "@/app/accounts";
import { useNotifications } from "@/app/notifications";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { TabPanel, Tabs } from "@/components/Tabs";
import { toast } from "@/components/Toast";
import { workLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import { useSince } from "@/lib/since";
import { useNoticeWords } from "./useNoticeWords";
import "./notifications.css";

type Show = "all" | "attention";

/** One that stays new, and in the list, until the person has done what it asks. */
const isHeld = (item: Notification) => item.payload.held === true;

/** Where a problem of the library itself is answered. */
const SOURCES = { to: "/sources", label: "downloads.toSources" } as const;
const STORAGE = { to: "/settings/downloads#storage", label: "downloads.toStorage" } as const;
const TEND: Record<string, { to: string; label: StringKey } | undefined> = {
  "source-auth": SOURCES, "source-bootstrap": SOURCES, "plugin-update": SOURCES, "catalog-suspicious": SOURCES,
  "storage-low": STORAGE, "storage-unavailable": STORAGE,
  "backup-failed": { to: "/settings/backup", label: "notify.toBackup" },
};

/**
 * Notifications (Master §30, §32.13). Needs attention (§32.2, §44) is the same list with only what is unresolved and
 * can be acted on. Marking things seen never touches reading state (INV-22).
 *
 * Who opened the list has seen it, so the number on the bell goes at once. What was new keeps its mark until the list
 * is closed, and what still needs somebody says so for as long as it does.
 */
export function NotificationsDrawer({ onClose }: { onClose: () => void }) {
  const { t, errorText } = useI18n();
  const counts = useNotifications();
  const [show, setShow] = useState<Show>("all");
  const attention = show === "attention";
  const { data, error, reload } = useResource<NotificationsResponse>("/api/notifications", attention ? { attention: true } : undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const items = data?.notifications ?? [];
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const isNew = (item: Notification) => !item.seen || fresh.has(item.id);
  const { refresh } = counts;

  useEffect(() => {
    const unseen = (data?.notifications ?? []).filter((item) => !item.seen && !isHeld(item));
    if (unseen.length === 0) return;
    setFresh((known) => new Set([...known, ...unseen.map((item) => item.id)]));
    // Nobody asked for this, so a failure is no message: the number stays, and the button says why when it is pressed.
    api.post("/api/notifications/mark-all-seen").then(refresh, () => undefined);
  }, [data, refresh]);

  const act = async (call: Promise<unknown>) => {
    setProblem(null);
    try {
      await call;
      return true;
    } catch (error) {
      setProblem(errorText(error));
      return false;
    } finally {
      reload();
      void counts.refresh();
    }
  };

  const markAll = async () => { if (await act(api.post("/api/notifications/mark-all-seen"))) setFresh(new Set()); };

  return (
    <Sheet title={t("notify.title")} onClose={onClose}>
      <Tabs<Show> id="notices" label={t("notify.title")} value={show} onChange={setShow} tabs={[
        { id: "all", label: t("notify.all") },
        { id: "attention", label: t("notify.attention"), count: counts.attention > 0 ? counts.attention : undefined },
      ]} />
      <TabPanel id="notices" value={show} className="notes__panel">
        {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>}
        {problem !== null && <Notice kind="problem">{problem}</Notice>}
        {data === null && error === null && <Skeleton shape="rows" count={4} />}
        {data !== null && items.length === 0 && <Empty title={t(attention ? "notify.emptyAttention" : "notify.empty")} />}
        {/* Emptying the list waits until nothing in it is marked as new. */}
        {!attention && (items.some((item) => isNew(item) && !isHeld(item))
          ? <div className="notes__tidy"><Button onClick={() => void markAll()}>{t("notify.markAll")}</Button></div>
          : items.some((item) => item.seen) && <div className="notes__tidy"><Button onClick={() => void act(api.post("/api/notifications/clear-seen"))}>{t("notify.clearSeen")}</Button></div>)}
        {items.length > 0 && (
          <ul className="notes" role="list">
            {items.map((item) => <Note key={item.id} item={item} isNew={isNew(item)} onClose={onClose} onAct={act} />)}
          </ul>
        )}
      </TabPanel>
    </Sheet>
  );
}

/**
 * One notice: what it is about, what happened, and the one step that answers it (§44): open the work, try the download
 * again, or go to the source, the storage or the backups. Those three belong to an account manager.
 */
function Note({ item, isNew, onClose, onAct }: { item: Notification; isNew: boolean; onClose: () => void; onAct: (call: Promise<unknown>) => Promise<boolean> }) {
  const { t } = useI18n();
  const { account } = useAccounts();
  const since = useSince();
  const words = useNoticeWords()(item);
  const [busy, setBusy] = useState(false);
  const payload = item.payload as { work_id?: string; track_id?: string; unit_id?: string };
  const kind = item.dedupe_key.split(":")[0]!;
  const open = item.state === "active";
  const tend = open && account.is_manager ? TEND[kind] : undefined;
  const retry = open && kind === "download-failed" && payload.unit_id !== undefined;
  const again = async () => {
    setBusy(true);
    if (await onAct(api.post("/api/downloads", { unit_ids: [payload.unit_id] }))) toast.success(t("notify.retried"));
    setBusy(false);
  };
  return (
    <li className="notes__row" data-seen={!isNew}>
      <p className="notes__title" dir="auto">{words.title}</p>
      {words.line !== null && <p className="notes__line" dir="auto">{words.line}</p>}
      {words.more && <p className="notes__line" dir="auto">{words.more}</p>}
      <p className="notes__when">{(item.needs_attention || isHeld(item)) && <span className="notes__needs">{t("notify.needsYou")}</span>}{since(item.updated_at)}{!open && <span className="notes__solved">{t("notify.solved")}</span>}</p>
      {(payload.work_id || retry || tend || isHeld(item)) && (
        <div className="notes__actions">
          {retry && <Button busy={busy} onClick={() => void again()}>{t("downloads.retry")}</Button>}
          {isHeld(item) && <LinkButton to="/me" onClick={onClose}>{t("notify.accountPassword.go")}</LinkButton>}
          {tend && <LinkButton to={tend.to} onClick={onClose}>{t(tend.label)}</LinkButton>}
          {payload.work_id && <LinkButton variant={retry ? "ghost" : undefined} to={workLink(payload.work_id, payload.track_id)} onClick={onClose}>{t("work.open")}</LinkButton>}
        </div>
      )}
    </li>
  );
}
