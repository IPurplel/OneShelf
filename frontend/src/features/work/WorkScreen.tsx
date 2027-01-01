import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";

import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { usePageTitle } from "@/app/pageTitle";
import { useLive } from "@/app/live";
import { ApiError, api } from "@/api/client";
import type { Track, Unit, WorkDetails } from "@/api/types";
import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Icon } from "@/components/Icon";
import { ExportWizard } from "@/features/export/ExportWizard";
import { useI18n } from "@/i18n/i18n";
import { languageName } from "@/i18n/language";
import { chapters } from "@/features/reader/chapterMemory";
import { preloadReader } from "@/features/reader/preload";
import { readAhead } from "@/features/reader/readAhead";
import { ShelvesPicker } from "@/features/shelf/ShelvesPicker";
import { typeLabel } from "@/lib/contentType";
import { CatalogStatus } from "./CatalogStatus";
import { ChapterList } from "./ChapterList";
import { MergeWork } from "./MergeWork";
import { MoreAbout } from "./MoreAbout";
import { Sources } from "./Sources";
import { archivedTrack, type CatalogAttempt, downloadable, listingOnly, sourceLabel } from "./tracks";
import { useBulkDownload } from "./useBulkDownload";
import { useSeen } from "./useSeen";
import { useWorkActions } from "./useWorkActions";
import { WorkSide } from "./WorkSide";
import "./work.css";

// Seldom wanted, and this page is part of what Home loads first.

type CatalogRefresh = { state: string; unit_count: number; reason: string | null };
const WHOLE_BOOKS = ["book", "novel", "paper"];

/** One file with nothing to choose from: a book or a paper, or a single thing that is not numbered. */
const onlyFile = (data: WorkDetails): Unit | null => {
  const [unit, ...others] = data.units;
  if (unit === undefined || others.length > 0) return null;
  return WHOLE_BOOKS.includes(data.work.content_type ?? "") || unit.number === null || unit.unit_type === "one_shot" ? unit : null;
};

/**
 * A work (Master §32.8): read on with one press, a few things to do with it, and its chapters at once. Everything
 * that is only sometimes wanted is under "More" and "More about this".
 */
export function WorkScreen({ workId }: { workId?: string }) {
  const params = useParams();
  const id = workId ?? params.workId ?? "";
  const { t } = useI18n();
  // The reader can send someone here to a *named* track when it could not find their unit there (§26.16).
  const [search, setSearch] = useSearchParams();
  const trackId = search.get("track");
  const { data, error, reload } = useResource<WorkDetails>(`/api/works/${id}`, trackId ? { track_id: trackId } : undefined);
  usePageTitle(data?.work.title);
  // Reading is what a work's page is for: its code is fetched while the person looks at the chapters.
  useEffect(() => { preloadReader(); }, []);
  // Chapters turn "Downloaded" as they finish. A batch sends many job events, so they are gathered into one re-read.
  const refreshSoon = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive(["download.job", "shelf.changed", "work.changed"], () => {
    if (refreshSoon.current !== null) return;
    refreshSoon.current = setTimeout(() => { refreshSoon.current = null; reload(); }, 800);
  });
  useEffect(() => () => { if (refreshSoon.current !== null) clearTimeout(refreshSoon.current); }, []);

  useSeen(data);
  useGettingReady(id, data);
  const { attempt, refreshCatalog } = useCatalog(id, data, trackId, reload);

  const problem = error ?? (data !== null && trackId !== null && data.selected_track_id !== trackId ? t("work.trackUnavailable") : null);
  if (problem !== null) {
    return (
      <section className="screen" role="alert">
        <Empty level={1} title={t("work.problem.title")} action={<>
          <Button variant="primary" onClick={reload}>{t("reader.retry")}</Button>
          {error === null ? <LinkButton variant="ghost" to={`/works/${id}`}>{t("work.problem.sources")}</LinkButton>
            : <LinkButton variant="ghost" to="/shelf">{t("work.problem.shelf")}</LinkButton>}
        </>}>{problem}</Empty>
      </section>
    );
  }
  if (data === null) return <WorkSkeleton />;
  return <Work key={id} data={data} attempt={attempt} reload={reload} refreshCatalog={refreshCatalog} onTrack={(next) => {
    const query = new URLSearchParams(search);
    if (next === null) query.delete("track"); else query.set("track", next);
    setSearch(query);
  }} />;
}

/** Someone who stays on this page is about to read: the first page they would see is fetched now, and no more. */
function useGettingReady(id: string, data: WorkDetails | null) {
  const opening = data?.continue_unit_id ?? null;
  const trackId = data?.selected_track_id ?? null;
  const track = data?.tracks.find((each) => each.id === trackId) ?? null;
  // The reader opens with what this page already knows, and the chapter about to be opened is got ready.
  useLayoutEffect(() => chapters.hold(id), [id]);
  // Before the page can be pressed: a source that only lists its works has no chapter to get ready.
  useLayoutEffect(() => {
    if (data !== null && data.selected_track_id !== null) chapters.rememberDetails(id, data.selected_track_id, data);
  }, [id, data]);
  const readable = opening !== null && track?.kind === "source" && !listingOnly(track)
    && !archivedTrack(track) && data?.units.find((unit) => unit.id === opening)?.downloaded === false;
  useEffect(() => {
    if (!readable || opening === null) return;
    const timer = setTimeout(() => readAhead(opening, { limit: 1, next_pages: 0 }), 800);
    return () => clearTimeout(timer);
  }, [readable, opening]);
  useEffect(() => {
    if (opening === null) return;
    const timer = setTimeout(() => chapters.warm(opening), 800);
    return () => clearTimeout(timer);
  }, [opening, trackId]);
}

/** Asking the source for its chapter list: once by itself when the library has none, and whenever a person wants it. */
function useCatalog(id: string, data: WorkDetails | null, trackId: string | null, reload: () => void) {
  const location = useLocation();
  const alreadyChecked = useRef(new Set<string>());
  const openedAttempt = (location.state as { catalogAttempt?: CatalogAttempt } | null)?.catalogAttempt ?? null;
  const [latest, setLatest] = useState<CatalogAttempt | null>(null);

  const refreshCatalog = useCallback(async (selected: Track, first = false) => {
    setLatest({ trackId: selected.id, status: "checking", reason: null });
    try {
      const result = await api.post<CatalogRefresh>(`/api/tracks/${selected.id}/catalog/refresh`, first ? { first: true } : undefined);
      const status = result.state === "incomplete" || result.state === "suspicious" ? result.state
        : result.state === "trusted" || result.state === "unchanged" || result.state === "recovered"
          ? result.unit_count > 0 ? "loaded" : "empty" : "failed";
      setLatest({ trackId: selected.id, status, reason: result.reason });
      reload();
    } catch (error) {
      const status = error instanceof ApiError && error.code === "SESSION_REQUIRED" ? "session_required"
        : error instanceof ApiError && error.code === "RATE_LIMITED" ? "rate_limited" : "failed";
      setLatest({ trackId: selected.id, status, reason: error instanceof ApiError ? error.code : null });
    }
  }, [reload]);

  useEffect(() => {
    if (data === null || data.units.length > 0 || data.selected_track_id === null || (trackId !== null && data.selected_track_id !== trackId)) return;
    const selected = data.tracks.find((track) => track.id === data.selected_track_id);
    if (selected?.kind !== "source" || archivedTrack(selected)) return;
    const key = `${id}:${selected.id}`;
    if (alreadyChecked.current.has(key)) return;
    alreadyChecked.current.add(key);
    if (openedAttempt?.trackId === selected.id) return;
    void refreshCatalog(selected, true);
  }, [data, id, openedAttempt?.trackId, refreshCatalog, trackId]);

  const selected = data?.selected_track_id ?? null;
  const attempt = latest?.trackId === selected ? latest : openedAttempt?.trackId === selected ? openedAttempt : null;
  return { attempt, refreshCatalog };
}

function Work({ data, attempt, reload, refreshCatalog, onTrack }: {
  data: WorkDetails; attempt: CatalogAttempt | null; reload: () => void;
  refreshCatalog: (track: Track) => Promise<void>; onTrack: (trackId: string | null) => void;
}) {
  const { t, tn, percent, language } = useI18n();
  const { work, tracks, units } = data;
  const track = tracks.find((each) => each.id === data.selected_track_id) ?? null;
  const actions = useWorkActions(data, track, reload);
  const bulk = useBulkDownload(units);
  const [open, setOpen] = useState<"about" | "sources" | "shelves" | "export" | "merge" | null>(null);
  const [choosing, setChoosing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const titleCut = useCut(title, work.title);
  const close = () => setOpen(null);
  const single = onlyFile(data);

  const kind = work.content_type === null ? "" : typeLabel(work.content_type, t);
  const spoken = track === null ? "" : languageName(track.language, language);
  const from = track !== null && track.kind !== "local" ? sourceLabel(track) : null;
  const what = track === null ? kind
    : from === null ? (kind === "" ? spoken : t("card.kindLanguage", { kind, language: spoken }))
    : kind === "" ? t("work.track.from", { language: spoken, source: from }) : t("work.what", { kind, language: spoken, source: from });
  const choose = () => {
    setChoosing(true);
    list.current?.scrollIntoView?.({ block: "start" });
  };
  return (
    <article className="work">
      <BackToShelf />
      <WorkSide data={data} track={track} single={single} actions={actions} bulk={bulk} onChoose={choose}
                onShelves={() => setOpen("shelves")} onExport={() => setOpen("export")} onMerge={() => setOpen("merge")} />
      <div className="work__main">
        <header className="work__head">
          {/* In its own direction, so that what does not fit is its end and never its first words. */}
          <h1 ref={title} className={`work__title${titleCut ? " is-cut" : ""}`} dir="auto" title={work.title}>{work.title}</h1>
          <p className="work__what">{what}</p>
          {work.creator && <p className="work__what"><bdi>{work.creator}</bdi></p>}
          {actions.completed && <p className="work__state">{t("work.finished")}</p>}
          {single !== null && single.read_state === "partial" && <p className="work__state">{t("card.read", { percent: percent(single.fraction) })}</p>}
        </header>
        <div className="work__words">
          {track !== null && listingOnly(track) && <p className="work__quiet">{t("work.listingOnly", { source: sourceLabel(track) })}</p>}
          <Description text={work.description ?? ""}>
            <button type="button" className="work__more" onClick={() => setOpen("about")}>{t("work.about.title")}</button>
            {tracks.length > 1 && <button type="button" className="work__more" onClick={() => setOpen("sources")}>{tn("work.about.choices", tracks.length)}</button>}
          </Description>
        </div>
        <div ref={list} className="work__chapters">
          {units.length === 0 ? <CatalogStatus track={track} attempt={attempt} onRetry={() => { if (track) void refreshCatalog(track); }} onSources={() => setOpen("sources")} />
            : single === null && <ChapterList units={units} workId={work.id} trackId={data.selected_track_id} currentId={data.continue_unit_id} followed={actions.following}
                                              fetchable={downloadable(track)} bulk={bulk} choosing={choosing} onChoosing={setChoosing} onChanged={reload} />}
        </div>
      </div>
      {actions.dialogs}
      {(open === "about" || open === "sources") && (
        <MoreAbout data={data} at={open === "sources" ? "sources" : "top"} onClose={close} sources={
          <Sources tracks={tracks} selected={data.selected_track_id} workId={work.id} attempt={attempt} onRefresh={refreshCatalog} onChanged={reload}
                   onChoose={(next) => { close(); onTrack(next); }} />} />
      )}
      {open === "shelves" && <ShelvesPicker workId={work.id} title={work.title} onClose={() => { close(); reload(); }} />}
      {open === "export" && <ExportWizard workId={work.id} trackId={data.selected_track_id} onClose={close} />}
      {open === "merge" && <MergeWork workId={work.id} title={work.title} onClose={close} onMerged={reload} />}
    </article>
  );
}

/** Whether some of a text does not fit in its lines. While it is shown whole, the answer from before stands. */
function useCut(words: RefObject<HTMLElement | null>, text: string, whole = false): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const box = words.current;
    if (box === null || whole) return;
    const look = () => setCut(box.scrollHeight > box.clientHeight + 2);
    look();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(look);
    observer.observe(box);
    return () => observer.disconnect();
  }, [words, text, whole]);
  return cut;
}

/** Two lines of what it is about, and under them the ways to more. */
function Description({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useI18n();
  const words = useRef<HTMLParagraphElement>(null);
  const [whole, setWhole] = useState(false);
  const longer = useCut(words, text, whole);
  return <>
    {text !== "" && <p ref={words} className={whole ? undefined : "work__two"} dir="auto">{text}</p>}
    <div className="work__ways">
      {longer && <button type="button" className="work__more" aria-expanded={whole} onClick={() => setWhole(!whole)}>{t(whole ? "work.description.less" : "work.description.more")}</button>}
      {children}
    </div>
  </>;
}

/** On a phone there is no menu beside the page and, installed, no browser around it. */
function BackToShelf() {
  const { t } = useI18n();
  const phone = useMediaQuery(MOBILE_QUERY);
  if (!phone) return null;
  return <div className="work__back"><Link className="screen__back" to="/shelf"><Icon name="back" size={20} />{t("shelf.title")}</Link></div>;
}

/** The page in its real measures, so that nothing moves when the work arrives. */
function WorkSkeleton() {
  const { t } = useI18n();
  return (
    <div className="work is-loading" role="status">
      <span className="visually-hidden">{t("state.loading")}</span>
      <BackToShelf />
      <div className="work__side" aria-hidden="true">
        <div className="work__cover"><span className="cover" /><span className="ledge" /></div>
        <div className="work__do"><span className="skeleton__row work__wait" /><div className="work__tiles"><span className="tile" /><span className="tile" /><span className="tile" /><span className="tile" /></div></div>
      </div>
      <div className="work__main" aria-hidden="true">
        <div className="work__head skeleton"><span className="skeleton__bar work__waitTitle" /><span className="skeleton__bar" /></div>
        <div className="work__words skeleton"><span className="skeleton__bar" /><span className="skeleton__bar" /></div>
        <div className="work__chapters skeleton">{Array.from({ length: 8 }, (_, at) => <span key={at} className="skeleton__row" />)}</div>
      </div>
    </div>
  );
}
