import { useId, useState } from "react";
import { Link } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { useLive } from "@/app/live";
import { Button, LinkButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Empty } from "@/components/Empty";
import { MenuButton } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { BackToMe } from "@/features/me/BackToMe";
import { useI18n } from "@/i18n/i18n";
import { useSince } from "@/lib/since";
import { BatchDetails, type BatchDetail } from "./BatchDetails";
import { reasonFor } from "./reasons";
import "./downloads.css";

export type Batch = {
  batch_id: string;
  state: "active" | "paused" | "completed" | "completed_with_issues" | "failed" | "canceled";
  completed: number;
  failed: number;
  pending: number;
  canceled: number;
  skipped: number;
  counts: Record<string, number>;
  /** How many chapters failed, by what went wrong. */
  problems?: Record<string, number>;
  label?: string | null;
  created_at?: string;
  works?: { work_id: string; title: string }[];
  works_total?: number;
  /** The list is the household's and names nobody: whether this person may pause, cancel or retry it. */
  may_change?: boolean;
};

const FIRST = 20, MOST = 200;
const GROUPS = ["needs", "now", "waiting", "done"] as const;
type Group = typeof GROUPS[number];

const held = (batch: Batch) => batch.state !== "paused" && !!batch.counts.WAITING_FOR_SESSION;

/**
 * Where a download stands. One with chapters behind it stays under "now" while the next one is still in line, or it
 * would jump between two groups after every chapter.
 */
function groupOf(batch: Batch, manager: boolean): Group {
  if (batch.failed > 0 && batch.pending === 0 && batch.may_change) return "needs";
  if (held(batch) && manager) return "needs";
  if (batch.state === "paused") return "waiting";
  if (batch.state !== "active") return "done";
  const later = ["RETRY_WAIT", "WAITING_FOR_RATE_LIMIT", "WAITING_FOR_SESSION"].reduce((sum, state) => sum + (batch.counts[state] ?? 0), 0);
  const inLine = batch.counts.QUEUED ?? 0;
  return later < batch.pending && (batch.completed > 0 || later + inLine < batch.pending) ? "now" : "waiting";
}

/** What is on its way, what waits, what needs somebody, and what has come. */
export function DownloadsScreen() {
  const { t, errorText } = useI18n();
  const { account } = useAccounts();
  const [limit, setLimit] = useState(FIRST);
  const { data, error, loading, reload } = useResource<{ batches: Batch[] }>("/api/downloads", { limit });
  // The queue moves on its own, so the page follows the library and never guesses.
  useLive(["download.batch", "download.job"], reload);
  const [clearing, setClearing] = useState(false);

  const clear = async () => {
    setClearing(false);
    try {
      await api.delete("/api/downloads/history");
      toast.success(t("downloads.cleared"));
    } catch (failure) {
      toast.error(errorText(failure));
    }
    reload();
  };

  const batches = data?.batches ?? [];
  const groups = GROUPS.map((group) => ({ group, items: batches.filter((batch) => groupOf(batch, account.is_manager) === group) }))
    .filter(({ items }) => items.length > 0);
  const finished = batches.some((batch) => batch.pending === 0);

  return (
    <section className="screen screen--narrow">
      <BackToMe />
      <div className="screen__head">
        <h1 className="screen__title">{t("downloads.title")}</h1>
        <div className="screen__actions">
          <LinkButton to="/shelf?view=downloaded">{t("downloads.onShelf")}</LinkButton>
          <LinkButton to="/settings/downloads" icon="settings">{t("nav.settings")}</LinkButton>
        </div>
      </div>

      {data === null && error === null && <Skeleton shape="rows" />}
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data?.batches.length === 0 && (
        <Empty title={t("downloads.empty.title")} action={<LinkButton variant="primary" to="/shelf">{t("downloads.empty.action")}</LinkButton>}>{t("downloads.empty")}</Empty>
      )}

      {groups.map(({ group, items }) => (
        <section key={group} className="queue" aria-labelledby={`queue-${group}`}>
          <h2 id={`queue-${group}`}>{t(`downloads.group.${group}`)}</h2>
          <ul className="queue__list">{items.map((batch) => <Row key={batch.batch_id} batch={batch} group={group} onChange={reload} />)}</ul>
        </section>
      ))}

      {data !== null && batches.length > 0 && (
        <div className="screen__actions">
          {batches.length >= limit && limit < MOST && <Button busy={loading} onClick={() => setLimit(MOST)}>{t("downloads.older")}</Button>}
          {finished && account.is_manager && <Button variant="ghost" onClick={() => setClearing(true)}>{t("downloads.clear")}</Button>}
        </div>
      )}
      {clearing && <ConfirmDialog title={t("downloads.clearTitle")} body={t("downloads.clearExplain")} confirmLabel={t("downloads.clear")}
        onCancel={() => setClearing(false)} onConfirm={() => void clear()} />}
    </section>
  );
}

/** One download: what it is, how far it has come in words and as a bar, and the one thing that helps when it is stuck. */
function Row({ batch, group, onChange }: { batch: Batch; group: Group; onChange: () => void }) {
  const { t, tn, errorText } = useI18n();
  const since = useSince();
  const { account } = useAccounts();
  const list = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"pause" | "resume" | "retry-failed" | "cancel" | null>(null);
  const [asking, setAsking] = useState(false);
  const [offset, setOffset] = useState(0);
  const details = useResource<BatchDetail>(`/api/downloads/${batch.batch_id}`, offset ? { offset } : undefined, { skip: !open });
  useLive(["download.batch", "download.job", "shelf.changed"], () => { if (open) details.reload(); });

  const works = batch.works ?? [];
  const total = batch.completed + batch.failed + batch.canceled + batch.pending;
  const others = (batch.works_total ?? works.length) - 1;
  const name = works[0]?.title ?? batch.label ?? t("downloads.unnamed");
  const session = held(batch);
  // Each thing that went wrong once, however many chapters it stopped.
  const reasons = [...new Set([...(session ? ["auth_failure"] : []), ...Object.keys(batch.problems ?? {})].map(reasonFor))];

  const act = async (action: NonNullable<typeof busy>) => {
    setAsking(false);
    setBusy(action);
    try {
      await api.post(`/api/downloads/${batch.batch_id}/${action}`);
    } catch (failure) {
      toast.error(errorText(failure));
    }
    setBusy(null);
    onChange();
  };

  const state = batch.state === "paused" ? t("downloads.paused")
    : session ? (group === "needs" ? null : t("downloads.waitsForSession"))
    : group === "waiting" ? t(batch.counts.QUEUED ? "downloads.inLine" : "downloads.waitsForSource") : null;
  return (
    <li className="queue__row" data-group={group}>
      <p className="queue__name">
        {works[0] ? <Link to={`/works/${works[0].work_id}`}><bdi>{name}</bdi></Link> : <bdi>{name}</bdi>}
        {others > 0 && <>{" "}<span className="queue__others">{tn("downloads.others", others)}</span></>}
      </p>
      {(group === "now" || (group !== "done" && batch.completed > 0)) && (
        <progress className="queue__bar" data-still={group !== "now" || undefined} value={batch.completed} max={total} aria-label={t("downloads.progressOf", { title: name })} />
      )}
      <p className="queue__facts">
        {state && <span>{state}</span>}
        {(group !== "done" || batch.completed < total) && batch.completed > 0 && <span>{t("downloads.doneOf", { done: batch.completed, total })}</span>}
        {group !== "done" && batch.completed === 0 && batch.pending > 0 && <span>{tn("downloads.chapters", total)}</span>}
        {group === "done" && batch.completed === total && total > 0 && <span>{tn("downloads.chapters", total)}</span>}
        {batch.failed > 0 && <span className="queue__bad">{tn("downloads.failed", batch.failed)}</span>}
        {batch.canceled > 0 && <span>{tn("downloads.canceled", batch.canceled)}</span>}
        {batch.created_at && <time dateTime={batch.created_at}>{since(batch.created_at)}</time>}
      </p>
      {group === "needs" && <ul className="queue__why">{reasons.map((reason) => <li key={reason}>{t(reason)}</li>)}</ul>}
      <div className="queue__actions">
        {batch.may_change && batch.failed > 0 && (
          <Button icon="refresh" busy={busy === "retry-failed"} aria-label={t("downloads.retryOf", { title: name })} onClick={() => void act("retry-failed")}>{t("downloads.retry")}</Button>
        )}
        {account.is_manager && reasons.includes("downloads.error.auth") && <LinkButton to="/sources">{t("downloads.toSources")}</LinkButton>}
        {account.is_manager && reasons.includes("downloads.error.storage") && <LinkButton to="/settings/downloads#storage">{t("downloads.toStorage")}</LinkButton>}
        {batch.may_change && batch.state === "active" && (
          <Button busy={busy === "pause"} aria-label={t("downloads.pauseOf", { title: name })} onClick={() => void act("pause")}>{t("downloads.pause")}</Button>
        )}
        {batch.may_change && batch.state === "paused" && (
          <Button busy={busy === "resume"} aria-label={t("downloads.resumeOf", { title: name })} onClick={() => void act("resume")}>{t("downloads.resume")}</Button>
        )}
        <Button variant="ghost" aria-expanded={open} aria-controls={list} aria-label={t(open ? "downloads.hideOf" : "downloads.showOf", { title: name })}
                onClick={() => setOpen(!open)}>{t(open ? "downloads.hide" : "downloads.show")}</Button>
        {batch.may_change && batch.pending > 0 && (
          <MenuButton label={t("downloads.more", { title: name })} title={name} entries={[{ label: t("downloads.cancel"), icon: "close", onSelect: () => setAsking(true) }]} />
        )}
      </div>
      <div id={list} hidden={!open}>
        {open && <BatchDetails batch={batch} resource={details} offset={offset} onPage={setOffset} />}
      </div>
      {asking && <ConfirmDialog danger title={t("downloads.cancelTitle", { title: name })} body={tn("downloads.cancelBody", batch.pending)}
        confirmLabel={t("downloads.cancel")} keepLabel={t("downloads.cancelKeep")} onCancel={() => setAsking(false)} onConfirm={() => void act("cancel")} />}
    </li>
  );
}
