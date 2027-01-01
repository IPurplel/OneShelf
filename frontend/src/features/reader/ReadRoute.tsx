import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { usePageTitle } from "@/app/pageTitle";
import { useResource } from "@/api/useApi";
import { useI18n } from "@/i18n/i18n";
import { BookReader } from "./BookReader";
import { chapters } from "./chapterMemory";
import { DownloadToRead } from "./DownloadToRead";
import { ReaderScreen } from "./ReaderScreen";
import { ReaderWaiting } from "./ReaderWaiting";
import { workLink } from "./links";
import { knownContext, type UnitContext } from "./unitContext";
import { useWorkDetails } from "./useWorkDetails";
import "@/styles/reading-fonts.css";
import "./reader.css";

/**
 * Resolve old unit-only links as well as explicit work/track links before selecting a reader.
 *
 * Keyed by the Work and its track, not by the chapter: the next chapter of the same track is the same reader.
 */
export function ReadRoute() {
  const { unitId = "" } = useParams();
  const [search] = useSearchParams();
  const workId = search.get("work");
  const trackId = search.get("track");
  return <ResolveUnit key={`${workId}:${trackId}`} unitId={unitId} workId={workId} trackId={trackId} />;
}
function ResolveUnit({ unitId, workId: linkedWork, trackId: linkedTrack }: {
  unitId: string; workId: string | null; trackId: string | null;
}) {
  const { t } = useI18n();
  const [search] = useSearchParams();
  const requestedFormat = search.get("format");
  // A link that names its Work (every link the app makes) lets the Work be read alongside the unit's context
  // instead of after it, and a chapter of a track that is open already needs no context at all.
  const [doubted, setDoubted] = useState<string | null>(null);
  const linked = linkedWork !== null && linkedTrack !== null ? chapters.details(linkedWork, linkedTrack)?.data ?? null : null;
  const known = linked === null || linkedTrack === null ? null
    : knownContext(linked, linkedTrack, unitId, chapters.kind(linkedTrack));
  const asked = useResource<UnitContext>(`/api/reader/units/${unitId}/context`, undefined,
                                         { skip: known !== null && doubted !== unitId });
  const context = asked.data ?? known;
  const workId = linkedWork ?? context?.work_id ?? null;
  const trackId = linkedTrack ?? context?.track_id ?? null;
  const work = useWorkDetails(workId, trackId, unitId);
  useLayoutEffect(() => (workId === null ? undefined : chapters.hold(workId)), [workId]);
  useEffect(() => { if (asked.data !== null) chapters.learn(asked.data); }, [asked.data]);
  // What was worked out turned out not to open: from here on the library's own answer about this chapter counts.
  const doubt = useCallback(() => setDoubted(unitId), [unitId]);

  const unit = work.data?.units.find((candidate) => candidate.id === unitId);
  const workTitle = work.data?.work.title;
  usePageTitle(unit?.title && unit.title !== workTitle ? `${unit.title} | ${workTitle}` : workTitle);

  const back = workLink(workId ?? "", trackId);
  if (context === null && asked.error !== null) return <Unavailable message={asked.error} back={back} retry={asked.reload} />;
  // The source lists this book but lets OneShelf neither show nor download it: its own page is the offer.
  if (context?.kind === "external") return <ExternalOnly url={context.url ?? null} back={back} />;
  if (unit === undefined && work.error !== null) return <Unavailable message={work.error} back={back} retry={work.reload} />;
  if (unit === undefined && work.data !== null && work.settled) {
    return <Unavailable message={t("reader.unitUnavailable")} back={back} retry={work.reload} />;
  }
  if (context === null || work.data === null || unit === undefined || workId === null || trackId === null) {
    return <ReaderWaiting title={work.data?.work.title} unit={unit?.title} back={back} />;
  }
  const { formats } = context;
  if (formats.length === 0 && work.data.tracks?.some(track => track.id === trackId && track.kind === "source"
      && track.listing_id === null && track.availability === "unavailable")) {
    return <section className="screen">
      <p className="notice notice--problem" role="alert">{t("work.track.archived")}</p>
      <Link className="button" to={back}>{t("reader.backToWork")}</Link>
    </section>;
  }
  const book = (format: "epub" | "pdf" | "text") =>
    <BookReader key={unitId} unitId={unitId} format={format} workId={workId} trackId={trackId} />;
  const pages = <ReaderScreen unitId={unitId} workId={workId} trackId={trackId} details={work.data}
                              onPagesFailed={doubt} onRefreshWork={work.reload} />;
  if (requestedFormat && formats.includes(requestedFormat)) {
    if (requestedFormat === "epub" || requestedFormat === "pdf" || requestedFormat === "text") return book(requestedFormat);
    if (requestedFormat === "cbz") return pages;
  }
  if (formats.includes("epub")) return book("epub");
  if (formats.includes("pdf")) return book("pdf");
  // A text unit is read in the Book Reader, downloaded or not: it has no pages to show (plugin API 1.2).
  if (context.kind === "text" || formats.includes("text")) return book("text");
  // A download-only source has no pages to show: the book is read from its file (plugin without `reader`).
  if (context.kind === "download") {
    return <DownloadToRead key={unitId} unitId={unitId} workId={workId} trackId={trackId}
                           download={context.download ?? { state: null, error: null }} onChange={asked.reload} />;
  }
  return pages;
}
function ExternalOnly({ url, back }: { url: string | null; back: string }) {
  const { t } = useI18n();
  return <section className="screen">
    <h1 className="screen__title">{t("reader.external.title")}</h1>
    <p className="screen__subtitle">{t("reader.external.body")}</p>
    <div className="firstrun__actions">
      {url && <a className="button button--primary" href={url} target="_blank" rel="noopener noreferrer">
        {t("reader.external.open")}</a>}
      <Link className="button" to={back}>{t("reader.backToWork")}</Link>
    </div>
  </section>;
}
function Unavailable({ message, back, retry }: { message: string; back: string; retry: () => void }) {
  const { t } = useI18n();
  return <section className="screen">
    <p className="notice notice--problem" role="alert">{message === "offline" ? t("state.offline") : message}</p>
    <button className="button" type="button" onClick={retry}>{t("reader.retry")}</button>
    <Link className="button" to={back}>{t("reader.backToWork")}</Link>
  </section>;
}
