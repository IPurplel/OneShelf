import { useState } from "react";
import { Link } from "react-router-dom";

import { api } from "@/api/client";
import type { Notification, NotificationsResponse } from "@/api/types";
import { useResource } from "@/api/useApi";
import { useNotifications } from "@/app/notifications";
import { Button } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Skeleton } from "@/components/Skeleton";
import { TabPanel, Tabs } from "@/components/Tabs";
import { workLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import "./notifications.css";

type Show = "all" | "attention";

/**
 * Notifications (Master §30, §32.13). Needs attention (§32.2, §44) is the same list with only what is unresolved and
 * can be acted on. Marking things seen never touches reading state (INV-22).
 */
export function NotificationsDrawer({ onClose }: { onClose: () => void }) {
  const { t, errorText } = useI18n();
  const counts = useNotifications();
  const [show, setShow] = useState<Show>("all");
  const attention = show === "attention";
  const { data, error, reload } = useResource<NotificationsResponse>("/api/notifications", attention ? { attention: true } : undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const items = data?.notifications ?? [];

  const act = async (call: Promise<unknown>) => {
    setProblem(null);
    try {
      await call;
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      reload();
      void counts.refresh();
    }
  };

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
        {items.length > 0 && (
          <ul className="notes" role="list">
            {items.map((item) => (
              <li key={item.id} className="notes__row" data-seen={item.seen ? "true" : "false"}>
                <Words item={item} />
                <NoteActions item={item} onClose={onClose} onAct={act} />
              </li>
            ))}
          </ul>
        )}
        {!attention && items.length > 0 && (
          <div className="notes__tidy">
            {items.some((item) => !item.seen) && <Button onClick={() => void act(api.post("/api/notifications/mark-all-seen"))}>{t("notify.markAll")}</Button>}
            {items.some((item) => item.seen) && <Button variant="ghost" onClick={() => void act(api.post("/api/notifications/clear-seen"))}>{t("notify.clearSeen")}</Button>}
          </div>
        )}
      </TabPanel>
    </Sheet>
  );
}

/** The library writes its notices in English; the one about the account's password is said in the reader's language. */
function Words({ item }: { item: Notification }) {
  const { t, number } = useI18n();
  const ours = item.dedupe_key === "account-password";
  const by = ours ? (item.payload as { by?: unknown }).by : undefined;
  return <>
    <span className="notes__title" dir="auto">{ours ? t("notify.accountPassword.title") : item.title}</span>
    {item.count > 1 && <span className="notes__count">{number(item.count)}</span>}
    <span className="notes__summary" dir="auto">{typeof by === "string" ? t("notify.accountPassword.by", { name: by }) : item.summary}</span>
  </>;
}

/**
 * Each problem offers the one step that answers it (§44): open the work, try the download again, reconnect
 * the source, or look at storage. The notification says which; nothing here guesses.
 */
function NoteActions({ item, onClose, onAct }: {
  item: Notification; onClose: () => void; onAct: (call: Promise<unknown>) => Promise<void>;
}) {
  const { t } = useI18n();
  const payload = item.payload as { work_id?: string; track_id?: string; unit_id?: string };
  const kind = item.dedupe_key.split(":")[0];
  const links: { to: string; label: string }[] = [];
  if (payload.work_id) links.push({ to: workLink(payload.work_id, payload.track_id), label: t("work.open") });
  if (kind === "source-auth" || kind === "source-bootstrap" || kind === "plugin-update") {
    links.push({ to: "/sources", label: t("nav.sources") });
  }
  if (kind === "storage-low" || kind === "storage-unavailable") {
    links.push({ to: "/settings/downloads#storage", label: t("downloads.toStorage") });
  }
  const retry = kind === "download-failed" && payload.unit_id && item.state === "active";
  if (links.length === 0 && !retry) return null;
  return (
    <span className="notes__actions">
      {retry && <button type="button" className="chip" onClick={() => void onAct(api.post("/api/downloads", { unit_ids: [payload.unit_id] }))}>{t("downloads.retry")}</button>}
      {links.map((link) => <Link key={link.to} className="chip" to={link.to} onClick={onClose}>{link.label}</Link>)}
    </span>
  );
}
