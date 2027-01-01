import { type ReactNode, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { api } from "@/api/client";
import type { ShelfEntry, ShelfResponse } from "@/api/types";
import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { Toggle, Toggles } from "@/components/Toggle";
import { WorkCard } from "@/components/WorkCard";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";
import { useWorkView, type WorkView } from "@/lib/workView";
import { plainName } from "@/lib/sourceName";
import { ResultCard } from "./ResultCard";
import { CATEGORIES, categoryLabel, languageLabel, readWords } from "./scopes";
import { exploreFor, SearchBox } from "./SearchBox";
import { SilentSources } from "./SilentSources";
import { useTyped } from "./typed";
import { useSearch } from "./useSearch";
import "./search.css";

type InstalledSource = { id: string; name: string; state: string; capabilities?: string[];
                         category?: string | null; languages?: string[] };
// Shown only until the installed sources are known (or if they cannot be read).
const FALLBACK_CATEGORIES = ["Manga", "Books", "Journal", "Academic books", "Children's books", "Manuscripts"];
const FALLBACK_LANGUAGES = ["AR"];

/**
 * The filters offered are the kinds and languages of the sources that can actually search, in the catalogue's own
 * order: one that nobody provides could only ever find nothing.
 */
function useFilters(): { categories: string[]; languages: string[]; names: ReadonlyMap<string, string> } {
  const { data } = useResource<{ sources?: InstalledSource[] }>("/api/sources");
  const sources = data?.sources ?? [];
  const names = new Map(sources.map((source) => [source.id, plainName(source.name)]));
  const searchable = sources.filter((source) => source.state === "active" && (source.capabilities ?? []).includes("search"));
  if (searchable.length === 0) return { categories: FALLBACK_CATEGORIES, languages: FALLBACK_LANGUAGES, names };
  const offered = new Set(searchable.map((source) => source.category).filter((value): value is string => !!value));
  const categories = [...CATEGORIES.filter((value) => offered.has(value)),
                      ...[...offered].filter((value) => !(CATEGORIES as readonly string[]).includes(value))];
  const codes = new Set(searchable.flatMap((source) => source.languages ?? []).map((code) => code.toUpperCase()).filter((code) => code !== "MULTI"));
  const first = ["AR", "EN"];
  const rank = (code: string) => (first.indexOf(code) + 1) || 9;
  return { categories, languages: [...codes].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 4), names };
}

/**
 * Explore (Master §6, §32.7): the search field, and what it found first of all. The library answers at once and its
 * works stay while the sources catch up; a source that did not answer is named after the results, never instead of
 * them, and there is no invented relevance score to show.
 */
export function SearchScreen({ children }: {
  /** What the page shows while nothing is searched for. */
  children?: ReactNode;
}) {
  const { t, tn, language } = useI18n();
  const { account } = useAccounts();
  const phone = useMediaQuery(MOBILE_QUERY);
  const { key } = useLocation();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useWorkView();
  const filters = useFilters();
  const typed = useTyped().trim();
  const categories = params.getAll("category"), languages = params.getAll("language");

  // Filters can be written too ("lang:ar"): they become filters, and leave the words.
  const asked = readWords(params.get("q") ?? "");
  useEffect(() => {
    if (asked.categories.length + asked.languages.length === 0) return;
    const next = new URLSearchParams();
    if (asked.query !== "") next.set("q", asked.query);
    for (const value of new Set([...categories, ...asked.categories])) next.append("category", value);
    for (const value of new Set([...languages, ...asked.languages])) next.append("language", value);
    setParams(next, { replace: true });
  });
  const words = asked.categories.length + asked.languages.length > 0 ? "" : asked.query;
  const isLink = /^https?:\/\//i.test(words);
  const { update, problem, again, retrying, retryProblem, retry } = useSearch({ words, isLink, categories, languages, turn: key });

  const toggle = (kind: "category" | "language", value: string) => {
    const next = new URLSearchParams(params);
    const now = kind === "category" ? categories : languages;
    next.delete(kind);
    for (const other of now.includes(value) ? now.filter((one) => one !== value) : [...now, value]) next.append(kind, other);
    setParams(next);
  };
  const filtered = categories.length + languages.length > 0;
  const unfiltered = () => setParams({ q: words });
  /** What there is to choose between, and what was written by hand, which has to be there to be taken off. */
  const withChosen = (offered: readonly string[], chosen: readonly string[]) =>
    [...(offered.length > 1 ? offered : []), ...chosen.filter((value) => offered.length < 2 || !offered.includes(value))];
  const kinds = withChosen(filters.categories, categories), spoken = withChosen(filters.languages, languages);
  const nameOf = (source: string) => filters.names.get(source) ?? source.replace(/^oneshelf\./, "");
  const results = update?.results ?? [];
  const waiting = update === null || update.stage === "complete" ? 0 : update.sources_total - update.sources_done - update.sources_failed;
  const silent = Object.entries(update?.source_status ?? {}).flatMap(([id, status]) => (status.state === "failed" ? [{ id, category: status.category }] : []));
  const nobody = update !== null && !isLink && update.sources_total === 0;

  const tools = (words !== "" || filtered) && !isLink;
  const status = words !== "" && !isLink && update !== null && problem === null && (
    <p className="explore__status" role="status">{waiting > 0 ? tn("search.waiting", waiting) : update.stage === "complete" && results.length > 0 ? tn("search.found", results.length) : ""}</p>
  );
  // With nothing to choose between on a phone, how many there are stands on the line of the views.
  const beside = phone && tools && kinds.length + spoken.length === 0;

  return (
    <section className="screen explore">
      {phone && <SearchBox large />}
      <header className="explore__head">
        <h1 className="screen__title">{words === "" ? t("nav.discover") : isLink ? t("search.link") : t("search.title", { words: isolate(words) })}</h1>
        {!beside && status}
      </header>

      {tools && (
        <div className="explore__tools">
          {beside && status}
          {kinds.length + spoken.length > 0 && <Toggles line label={t("search.filters")}>
            {kinds.map((value) =>
              <Toggle key={value} on={categories.includes(value)} onClick={() => toggle("category", value)}>{categoryLabel(value, language)}</Toggle>)}
            {spoken.map((code) =>
              <Toggle key={`language:${code}`} on={languages.includes(code)} onClick={() => toggle("language", code)}>{languageLabel(code, language)}</Toggle>)}
          </Toggles>}
          {words !== "" && <ViewPicker view={view} onChange={setView} />}
        </div>
      )}

      {words === "" && (typed !== "" ? <OnShelf words={typed} view={view} /> : children)}

      {words !== "" && <>
        {problem !== null && <Notice kind="problem" action={<Button onClick={again}>{t("reader.retry")}</Button>}>{problem}</Notice>}
        {update === null && problem === null && <WorkGridSkeleton view={view} />}
        {results.length > 0 && (
          <WorkGrid view={view} label={t("search.results")}>
            {results.map((result) => <ResultCard key={result.work_id ?? `${result.title}:${result.provenance[0]?.listing_key ?? ""}`} result={result} />)}
          </WorkGrid>
        )}
        {/* The library knew nothing, and the sources are still being asked. */}
        {update !== null && results.length === 0 && waiting > 0 && problem === null && <WorkGridSkeleton view={view} />}
        {nobody && (filtered && (update.sources_available ?? 0) > 0
          ? <Empty title={t("search.noneFiltered")} action={<Button onClick={unfiltered}>{t("search.unfiltered")}</Button>} />
          : <Notice action={account.is_manager && <LinkButton to="/sources">{t("search.addSource")}</LinkButton>}>
              {t(account.is_manager ? "search.noSources" : "search.noSourcesAsk")}
            </Notice>)}
        {update?.stage === "complete" && results.length === 0 && !nobody && (
          <Empty title={t("search.nothing", { words: isolate(words) })} action={filtered && <Button onClick={unfiltered}>{t("search.unfiltered")}</Button>}>{t("search.nothing.body")}</Empty>
        )}
        {silent.length > 0 && <SilentSources silent={silent} nameOf={nameOf} retrying={retrying} onRetry={() => void retry(silent.map(({ id }) => id))} />}
        {retryProblem !== null && <Notice kind="problem">{t("search.retryFailed", { source: isolate(nameOf(retryProblem.source)), message: retryProblem.message })}</Notice>}
      </>}
    </section>
  );
}

const PAUSE_MS = 250;

/** While the words are being written: what the shelf has by that name. The sources are asked only when asked to. */
function OnShelf({ words, view }: { words: string; view: WorkView }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const here = useLocation();
  const [found, setFound] = useState<readonly ShelfEntry[]>([]);
  useEffect(() => {
    let live = true;
    const say = (works: readonly ShelfEntry[]) => { if (live) setFound(works); };
    const timer = setTimeout(() => {
      api.get<ShelfResponse>("/api/shelf", { q: words }).then(({ entries }) => say(entries ?? []), () => say([]));
    }, PAUSE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [words]);
  return <>
    <Button icon="search" className="explore__ask" onClick={() => navigate(exploreFor(words, here))}>{t("search.ask", { words: isolate(words) })}</Button>
    {found.length > 0 && <>
      <h2>{t("search.onShelf")}</h2>
      <WorkGrid view={view} label={t("search.onShelf")}>
        {found.map((entry) => <WorkCard key={entry.work_id} work={{ ...entry, fraction: entry.read_fraction }} />)}
      </WorkGrid>
    </>}
  </>;
}
