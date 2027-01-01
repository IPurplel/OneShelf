import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { useLive } from "@/app/live";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import type { ShelfResponse } from "@/api/types";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { SearchField } from "@/components/Field";
import { MenuButton } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { TabPanel, Tabs } from "@/components/Tabs";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { freshOffShelf, type Follow } from "@/features/following/follows";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { useWorkView } from "@/lib/workView";
import { arrange, type Choice, type Entry, inTab, pick, readChoice, type Tab, TABS, writeChoice } from "./choice";
import { ShelfCard } from "./ShelfCard";
import type { Act } from "./acts";
import "./shelf.css";

// What only some visits need arrives when it is asked for.
const Acts = lazy(() => import("./acts").then((m) => ({ default: m.Acts })));
const Choosing = lazy(() => import("./Choosing").then((m) => ({ default: m.Choosing })));
const FilterSheet = lazy(() => import("./FilterSheet").then((m) => ({ default: m.FilterSheet })));
const TagsSheet = lazy(() => import("./TagsSheet").then((m) => ({ default: m.TagsSheet })));
const Chosen = lazy(() => import("./FilterSheet").then((m) => ({ default: m.Chosen })));
const MyShelves = lazy(() => import("./MyShelves").then((m) => ({ default: m.MyShelves })));
const Following = lazy(() => import("@/features/following/Following").then((m) => ({ default: m.Following })));

/** After the last letter: then the library is asked, and the address says what is being looked for. */
const PAUSE_MS = 250;

/**
 * The shelf (Master §22, §32.9): the works first, under one line that says which of them. It comes whole from the
 * library, once; tabs, filters, order and finding are the screen's own work, so they answer at once and never reach
 * a source (§22, §7).
 */
export function ShelfScreen() {
  const { t, tn, language } = useI18n();
  const { account } = useAccounts();
  const [params, setParams] = useSearchParams();
  const choice = useMemo(() => readChoice(params), [params]);
  const [find, setFind] = useState(choice.find);
  // Finding looks at the whole shelf; the tab chosen before is there again when the field is empty.
  const [foundTab, setFoundTab] = useState<Tab>("all");
  const finding = find.trim() !== "";
  const tab = finding ? foundTab : choice.tab;
  const [view, setView] = useWorkView();
  const [sheet, setSheet] = useState<"filter" | "tags" | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const [act, setAct] = useState<Act | null>(null);

  const shelf = useResource<ShelfResponse>("/api/shelf");
  const followed = useResource<{ follows: Follow[] }>("/api/follows");
  // A finished download or a change made elsewhere shows here without a refresh.
  useLive(["shelf.changed", "download.batch"], shelf.reload);
  useLive(["follow.changed", "follow.releases"], () => { shelf.reload(); followed.reload(); });
  // A refresh that failed says so above the works; it does not take them away.
  const last = useRef<readonly Entry[] | null>(null);
  if (shelf.data !== null) last.current = shelf.data.entries ?? [];
  const works = last.current;
  const follows = followed.data?.follows;
  // You can follow a work that is not on the shelf: its new chapters are new all the same.
  const entries = useMemo(() => works && [...works, ...freshOffShelf(follows ?? [], works)], [works, follows]);

  // Nothing at all: nothing to find, sort, look at another way or count either.
  const bare = entries?.length === 0;

  const change = (next: Partial<Choice>) => setParams(writeChoice({ ...choice, find, ...next }), { replace: true });
  const named = useOtherNames(find);
  useEffect(() => {
    if (find === choice.find) return;
    const timer = setTimeout(() => change({}), PAUSE_MS);
    return () => clearTimeout(timer);
  });

  const filtered = useMemo(() => entries && pick(entries, { ...choice, find }, named?.works), [entries, choice, find, named]);
  const shown = useMemo(() => filtered && arrange(filtered.filter((entry) => inTab(entry, tab)), choice.sort, tab, language),
    [filtered, tab, choice.sort, language]);
  // Several are chosen to change their place on the shelf; one that is only followed has none, so it steps aside.
  const onShelf = useMemo(() => shown && shown.filter((entry) => !entry.offShelf), [shown]);
  const listed = chosen === null ? shown : onShelf;
  const counts = useMemo(() => filtered && Object.fromEntries(TABS.map((name) => [name,
    filtered.filter((entry) => inTab(entry, name)).length])), [filtered]);

  const openTab = (next: Tab) => {
    if (finding && next !== "shelves") { setFoundTab(next); return; }
    setFind("");
    setFoundTab("all");
    setChosen(null);
    change({ tab: next, find: "" });
  };
  const narrowed = choice.only.length + choice.tags.length;
  const settled = () => { setChosen(null); shelf.reload(); followed.reload(); };
  const here = choice.only.includes("downloaded") ? (filtered ?? []).filter((entry) => (entry.downloaded_units ?? 0) > 0) : [];

  return (
    <section className="screen shelf">
      <header className="shelf__head">
        <h1 className="screen__title">{t("shelf.title")}</h1>
        {tab !== "shelves" && !bare && <ViewPicker view={view} onChange={setView} />}
        <MenuButton label={t("shelf.more")} title={t("shelf.title")} entries={[
          { label: t("shelf.batch.select"), icon: "check", disabled: !onShelf?.length, onSelect: () => setChosen(new Set()) },
          { label: t("tags.title"), icon: "tag", onSelect: () => setSheet("tags") },
        ]} />
      </header>

      <div className="shelf__tools">
        <Tabs id="shelf" label={t("shelf.views")} value={tab} onChange={openTab}
              tabs={TABS.map((id) => ({ id, label: t(`shelf.tab.${id}`), count: id === "shelves" || bare ? undefined : counts?.[id] }))} />
        {!bare && <div className="shelf__find">
          <SearchField label={t("shelf.search")} placeholder={t("nav.search")} value={find} onChange={(next) => { if (!finding) setFoundTab("all"); setFind(next); }} />
          {tab !== "shelves" && (
            <Button icon="sliders" onClick={() => setSheet("filter")} aria-pressed={narrowed > 0 || undefined}>
              <span>{t("shelf.filter")}</span>
            </Button>
          )}
        </div>}
      </div>
      {narrowed > 0 && tab !== "shelves" && <Suspense fallback={<div className="shelf__chosen" />}><Chosen choice={choice} onChange={change} /></Suspense>}

      {shelf.error !== null && (
        <Notice kind="problem" action={<Button onClick={shelf.reload}>{t("reader.retry")}</Button>}>
          {shelf.error === "offline" ? t("state.offline") : shelf.error}
        </Notice>
      )}
      {/* Its room is kept while the works are on their way, so they do not move when it comes. */}
      {choice.only.includes("downloaded") && tab !== "shelves" && (shown === null || here.length > 0) && (
        <div className="shelf__room" role="status">
          <span>{here.length > 0 && tn("shelf.room", here.length, { size: isolate(bytes(here.reduce((sum, entry) => sum + entry.total_bytes, 0))) })}</span>
          {account.is_manager && here.length > 0 && chosen === null && <Button icon="trash" onClick={() => setChosen(new Set())}>{t("files.freeUp")}</Button>}
        </div>
      )}

      <TabPanel id="shelf" value={tab} className="shelf__panel">
        {tab === "shelves" ? <Suspense fallback={<WorkGridSkeleton count={7} />}><MyShelves /></Suspense> : <>
          {shown === null && shelf.error === null && <WorkGridSkeleton view={view} />}
          {listed !== null && listed.length > 0 && (
            <WorkGrid view={view} label={t(`shelf.tab.${tab}`)}>
              {listed.map((entry) => (
                <ShelfCard key={entry.work_id} entry={entry} view={view} when={tab === "new"} size={choice.sort === "size" || choice.only.includes("downloaded")}
                           chosen={chosen === null ? undefined : chosen.has(entry.work_id)} mayDelete={account.is_manager}
                           onChoose={setChosen} onAct={setAct} />
              ))}
            </WorkGrid>
          )}
          {shown?.length === 0 && (finding ? named !== null && <Empty title={t("shelf.searchEmpty")}
              action={counts?.all ? <Button onClick={() => setFoundTab("all")}>{t("shelf.searchAll")}</Button>
                : <LinkButton to={`/discover?${new URLSearchParams({ q: find.trim() })}`}>{t("shelf.searchSources")}</LinkButton>} />
            : narrowed > 0 ? <Empty title={t("shelf.filterEmpty")} action={<Button onClick={() => change({ only: [], tags: [] })}>{t("shelf.filterClear")}</Button>} />
            : tab === "new" ? follows?.length !== 0 && <Empty title={t("shelf.empty.new")} />
            : bare || tab === "all" ? <Empty title={t("shelf.empty.all")} action={<LinkButton variant="primary" to="/discover">{t("shelf.empty.find")}</LinkButton>}>{t("shelf.empty.all.body")}</Empty>
            : <Empty title={t(`shelf.empty.${tab}`)}>{t(`shelf.empty.${tab}.body`)}</Empty>)}
          {tab === "new" && !finding && <Suspense fallback={null}><Following resource={followed} onDone={settled} /></Suspense>}
        </>}
      </TabPanel>

      {chosen !== null && onShelf !== null && (
        <Suspense fallback={null}>
          <Choosing works={onShelf} chosen={chosen} onChoose={setChosen} onDone={settled} mayDelete={account.is_manager} />
        </Suspense>
      )}
      {act !== null && <Suspense fallback={null}><Acts act={act} onClose={() => setAct(null)} onDone={settled} /></Suspense>}
      {sheet === "filter" && (
        <Suspense fallback={null}>
          <FilterSheet choice={choice} count={shown?.length ?? 0} onChange={change} onTags={() => setSheet("tags")} onClose={() => setSheet(null)} />
        </Suspense>
      )}
      {sheet === "tags" && (
        <Suspense fallback={null}>
          <TagsSheet onClose={() => setSheet(null)} onGone={(id) => { change({ tags: choice.tags.filter((tag) => tag !== id) }); shelf.reload(); }} />
        </Suspense>
      )}
    </section>
  );
}

/** Works the library finds by a name that is not the one on the card: another language, an author. Null while asking. */
function useOtherNames(find: string): { term: string; works: ReadonlySet<string> } | null {
  const term = find.trim();
  const [answer, setAnswer] = useState<{ term: string; works: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (term === "") return;
    let live = true;
    const timer = setTimeout(() => {
      const say = (works: string[]) => { if (live) setAnswer({ term, works: new Set(works) }); };
      // When it cannot answer, the titles on the shelf are still searched.
      api.get<ShelfResponse>("/api/shelf", { q: term }).then(({ entries }) => say((entries ?? []).map((entry) => entry.work_id)), () => say([]));
    }, PAUSE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [term]);
  return answer?.term === term ? answer : null;
}
