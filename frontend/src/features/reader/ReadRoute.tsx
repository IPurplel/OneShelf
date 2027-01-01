import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";

import { usePageTitle } from "@/app/pageTitle";
import { useResource } from "@/api/useApi";
import { Empty } from "@/components/Empty";
import { useChapterName } from "@/features/work/chapterName";
import { useSeen } from "@/features/work/useSeen";
import { useI18n } from "@/i18n/i18n";
import { BackToWork, KindOfWork } from "./BackToWork";
import { BookReader } from "./BookReader";
import { chapters } from "./chapterMemory";
import { DownloadToRead } from "./DownloadToRead";
import { ReaderScreen } from "./ReaderScreen";
import { CannotRead, ReaderSays, ReaderWaiting } from "./ReaderWaiting";
import { workLink } from "./links";
import { neighbours } from "./neighbours";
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
  const names = useChapterName();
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
  useSeen(work.data);
  useLayoutEffect(() => (workId === null ? undefined : chapters.hold(workId)), [workId]);
  useEffect(() => { if (asked.data !== null) chapters.learn(asked.data); }, [asked.data]);
  // What was worked out turned out not to open: from here on the library's own answer about this chapter counts.
  const doubt = useCallback(() => setDoubted(unitId), [unitId]);

  const unit = work.data?.units.find((candidate) => candidate.id === unitId);
  const workTitle = work.data?.work.title;
  usePageTitle(unit?.title && unit.title !== workTitle ? `${unit.title} | ${workTitle}` : workTitle);

  // A book that is one file is named by its work alone.
  const unitName = unit === undefined || unit.title === workTitle ? null : names.full(unit);
  const back = workLink(workId ?? "", trackId);
  const about = { title: workTitle, unit: unitName, back };
  const content = () => {
    if (context === null && asked.error !== null) return <CannotRead {...about} message={asked.error} retry={asked.reload} />;
    // The source lists this book but lets OneShelf neither show nor download it: its own page is the offer.
    if (context?.kind === "external") return <ExternalOnly url={context.url ?? null} about={about} />;
    if (unit === undefined && work.error !== null) return <CannotRead {...about} message={work.error} retry={work.reload} />;
    if (unit === undefined && work.data !== null && work.settled) {
      return <CannotRead {...about} message={t("reader.unitUnavailable")} retry={work.reload} />;
    }
    if (context === null || work.data === null || unit === undefined || workId === null || trackId === null) {
      return <ReaderWaiting {...about} />;
    }
    const { formats } = context;
    if (formats.length === 0 && work.data.tracks?.some(track => track.id === trackId && track.kind === "source"
        && track.listing_id === null && track.availability === "unavailable")) {
      return <ReaderSays {...about}><div role="alert">
        <Empty title={t("work.track.archived")} action={<BackToWork primary to={back} />} />
      </div></ReaderSays>;
    }
    const book = (format: "epub" | "pdf" | "text") =>
      <BookReader key={unitId} unitId={unitId} format={format} workId={workId} trackId={trackId}
                  title={work.data!.work.title} chapter={unitName} {...neighbours(work.data!.units, unitId)} />;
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
      return <DownloadToRead key={unitId} title={workTitle ?? ""} unitId={unitId} workId={workId} trackId={trackId}
                             download={context.download ?? { state: null, error: null }} onChange={asked.reload} />;
    }
    return pages;
  };
  return <KindOfWork.Provider value={work.data?.work.content_type ?? null}>{content()}</KindOfWork.Provider>;
}
type About = { title?: string; unit: string | null; back: string };
function ExternalOnly({ url, about }: { url: string | null; about: About }) {
  const { t } = useI18n();
  return <ReaderSays {...about}>
    <Empty title={t("reader.external.title")} action={<>
      {url && <a className="button button--primary button--large" href={url} target="_blank" rel="noopener noreferrer">{t("reader.external.open")}</a>}
      <BackToWork to={about.back} />
    </>}>{t("reader.external.body")}</Empty>
  </ReaderSays>;
}
