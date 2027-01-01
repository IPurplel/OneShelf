import { Link } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import type { Resource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { MenuButton, type MenuEntry } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { type Deleted, useFileDeletion } from "@/features/files/useFileDeletion";
import { readerLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import type { Batch } from "./DownloadsScreen";
import { reasonFor } from "./reasons";

type Job = {
  id: string;
  reading_unit_id: string;
  state: string;
  bytes_done?: number | null;
  bytes_total?: number | null;
  error_category?: string | null;
  work_id?: string | null;
  work_title?: string | null;
  track_id?: string | null;
  unit_title?: string | null;
  available?: boolean | null;
  available_format?: string | null;
  storage_root_name?: string | null;
};
export type BatchDetail = Batch & { jobs: Job[]; jobs_total?: number; limit?: number };

const PAGE = 500;
const STATES = ["QUEUED", "PREPARING", "DOWNLOADING", "VERIFYING", "PACKAGING", "COMMITTING", "COMPLETED", "PAUSED",
  "WAITING_FOR_SESSION", "WAITING_FOR_RATE_LIMIT", "RETRY_WAIT", "FAILED", "CANCELED", "RECOVERING"] as const;

/** The chapters of one download. A finished one opens in the reader only when the library says its file is there now. */
export function BatchDetails({ batch, resource, offset, onPage }: { batch: Batch; resource: Resource<BatchDetail>; offset: number; onPage: (offset: number) => void }) {
  const { t, tn } = useI18n();
  const { account } = useAccounts();
  const { data, error, loading, reload } = resource;
  const deletion = useFileDeletion(reload);
  const size = (value: number) => isolate(bytes(value));
  const step = data?.limit ?? PAGE, total = data?.jobs_total ?? 0;
  const several = (batch.works_total ?? 1) > 1;

  return (
    <div className="batchparts">
      {data === null && error === null && <Skeleton shape="lines" />}
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data?.jobs.length === 0 && <p className="batchparts__note">{t("downloads.noJobs")}</p>}
      <ul>{data?.jobs.map((job, index) => {
        const label = job.unit_title || t("downloads.unitFallback", { number: offset + index + 1 });
        const openable = job.state === "COMPLETED" && job.available === true;
        const state = STATES.find((each) => each === job.state);
        const moving = job.state !== "COMPLETED" && !!job.bytes_total;
        const entries: MenuEntry[] = openable ? [
          { label: t("downloads.save"), icon: "downloads", onSelect: () =>
            Object.assign(document.createElement("a"), { href: `/api/downloads/jobs/${job.id}/file`, download: "" }).click() },
          ...(account.is_manager ? [{ label: t("files.delete.action"), icon: "trash" as const, danger: true, onSelect: () => deletion.ask({
            title: t("files.delete.unitTitle", { title: label }), body: t("files.delete.unitBody"),
            run: () => api.delete<Deleted>(`/api/units/${job.reading_unit_id}/files`),
          }) }] : []),
        ] : [];
        return (
          <li key={job.id} className="batchparts__row">
            <div className="batchparts__words">
              {openable
                ? <Link className="batchparts__open" to={readerLink(job.reading_unit_id, job.work_id ?? "", job.track_id, job.available_format)}><bdi>{label}</bdi></Link>
                : <span><bdi>{label}</bdi></span>}
              <span className="batchparts__facts">
                {several && job.work_title && <bdi>{job.work_title}</bdi>}
                {job.state === "FAILED" ? <span className="queue__bad">{t(reasonFor(job.error_category))}</span>
                  : job.state === "COMPLETED" && job.available === false ? <span className="queue__bad">{t("downloads.unavailable")}</span>
                  : !openable && <span>{t(state ? `downloads.job.${state}` : "downloads.job.unknown")}</span>}
                {!!job.bytes_done && <span>{moving ? t("downloads.bytesProgress", { done: size(job.bytes_done), total: size(job.bytes_total!) }) : size(job.bytes_done)}</span>}
                {openable && job.storage_root_name && <span>{t("downloads.storedIn", { location: job.storage_root_name })}</span>}
              </span>
              {moving && <progress className="queue__bar" value={Math.min(job.bytes_total!, job.bytes_done ?? 0)} max={job.bytes_total!} aria-label={t("downloads.progressOf", { title: label })} />}
            </div>
            {entries.length > 0 && <MenuButton label={t("downloads.more", { title: label })} title={label} entries={entries} />}
          </li>
        );
      })}</ul>
      {(offset > 0 || total > step) && (
        <div className="queue__actions">
          <Button disabled={loading || offset === 0} onClick={() => onPage(Math.max(0, offset - step))}>{t("downloads.previousPage")}</Button>
          <Button disabled={loading || offset + step >= total} onClick={() => onPage(offset + step)}>{t("downloads.nextPage")}</Button>
        </div>
      )}
      {batch.skipped > 0 && <p className="batchparts__note">{tn("downloads.skippedExplanation", batch.skipped)}</p>}
      {deletion.dialog}
    </div>
  );
}
