import type { Track } from "@/api/types";
import { Button, LinkButton } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { useI18n } from "@/i18n/i18n";
import { languageName } from "@/i18n/language";
import type { StringKey } from "@/i18n/strings";
import { archivedTrack, type CatalogAttempt } from "./tracks";

const MESSAGES: Record<string, StringKey> = {
  empty: "work.catalog.empty", incomplete: "work.catalog.incomplete", session_required: "work.catalog.reconnect",
  rate_limited: "work.catalog.rateLimited", suspicious: "work.catalog.suspicious", unsupported: "work.catalog.unsupported",
};

/** Why there are no chapters to show, and the one thing to do about it. */
export function CatalogStatus({ track, attempt, onRetry, onSources }: {
  track: Track | null; attempt: CatalogAttempt | null; onRetry: () => void; onSources: () => void;
}) {
  const { t, language } = useI18n();
  const elsewhere = <Button onClick={onSources}>{t("work.sources.open")}</Button>;
  if (archivedTrack(track)) return <Notice action={elsewhere}>{t("work.track.archived")}</Notice>;
  if (track?.kind !== "source") return <Notice action={elsewhere}>{t("work.noUnits")}</Notice>;
  const status = attempt?.status ?? "checking";
  if (status === "checking") {
    return <div className="work__checking"><p role="status">{t("work.catalog.checking")}</p><Skeleton shape="rows" /></div>;
  }
  const again = <Button onClick={onRetry}>{t("work.catalog.retry")}</Button>;
  return (
    <Notice kind={status === "empty" ? "info" : "problem"}
            action={status === "session_required" ? <LinkButton to="/sources">{t("work.catalog.sources")}</LinkButton>
              : status === "empty" ? <>{elsewhere}{again}</> : again}>
      <p role={status === "empty" ? "status" : undefined}>
        {t(MESSAGES[status] ?? "work.catalog.failed", { language: languageName(track.language, language) })}
      </p>
    </Notice>
  );
}
