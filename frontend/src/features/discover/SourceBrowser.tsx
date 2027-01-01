import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { api } from "@/api/client";
import type { ResultWork } from "@/api/types";
import { Button } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Select } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Toggle, Toggles } from "@/components/Toggle";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { ResultCard } from "@/features/search/ResultCard";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";
import { useWorkView } from "@/lib/workView";
import { plainName } from "@/lib/sourceName";

export type Feed = "latest" | "trending";
export type DiscoverSource = { source_id: string; name: string; feeds: Feed[]; category: string | null; languages: string[] };
export type DiscoverItem = ResultWork & { on_shelf: boolean };
type FeedPage = { source_id: string; kind: Feed; page: number; has_more: boolean; cached: boolean; items: DiscoverItem[] };

/** More sources than this are a list to open, not a line to look along. */
const IN_A_LINE = 8;

const keyOf = (item: DiscoverItem) => {
  const first = item.provenance[0];
  return item.work_id ?? (first ? `${first.source_id}:${first.listing_key}` : item.title);
};

/** What one source has: its Latest or Popular list, a page at a time, in its own order. */
export function SourceBrowser({ sources }: { sources: readonly DiscoverSource[] }) {
  const { t, errorText } = useI18n();
  const [view, setView] = useWorkView();
  // Which source and list are in the address, so a choice survives a reload and can be shared.
  const [params, setParams] = useSearchParams();
  const source = sources.find((one) => one.source_id === params.get("source")) ?? sources[0]!;
  const kind: Feed = source.feeds.includes(params.get("kind") as Feed) ? params.get("kind") as Feed : source.feeds[0]!;
  const choose = (next: { source?: string; kind?: Feed }) => {
    const chosen = sources.find((one) => one.source_id === (next.source ?? source.source_id))!;
    const feed = next.kind && chosen.feeds.includes(next.kind) ? next.kind : chosen.feeds.includes(kind) ? kind : chosen.feeds[0]!;
    setParams({ source: chosen.source_id, kind: feed }, { replace: true });
  };

  const [items, setItems] = useState<readonly DiscoverItem[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const turn = useRef(0);

  const load = useCallback(async (next: number) => {
    const mine = ++turn.current;
    setBusy(true);
    setProblem(null);
    if (next === 1) { setItems([]); setPage(0); }
    try {
      const found = await api.get<FeedPage>("/api/discover/list", { source: source.source_id, kind, page: next });
      if (mine !== turn.current) return;          // the reader moved on to another source or list
      setItems((current) => {
        const before = next === 1 ? [] : current, seen = new Set(before.map(keyOf));
        return [...before, ...found.items.filter((item) => !seen.has(keyOf(item)))];
      });
      setPage(next);
      setHasMore(found.has_more);
    } catch (error) {
      if (mine === turn.current) setProblem(errorText(error));
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, [source.source_id, kind, errorText]);
  useEffect(() => { void load(1); }, [load]);

  const list = t("discover.listOf", { source: isolate(plainName(source.name)), list: t(`discover.feed.${kind}`) });
  return (
    <section className="browse" aria-labelledby="browse-title">
      <h2 id="browse-title">{sources.length === 1 ? t("discover.browseOne", { source: isolate(plainName(source.name)) }) : t("discover.browse")}</h2>
      {sources.length > IN_A_LINE
        ? <Select hideLabel label={t("discover.sources.label")} value={source.source_id} options={sources.map((one) => ({ value: one.source_id, label: plainName(one.name) }))} onChange={(next) => choose({ source: next })} />
        : sources.length > 1 && (
          <Toggles line label={t("discover.sources.label")}>
            {sources.map((one) => <Toggle key={one.source_id} on={one === source} onClick={() => choose({ source: one.source_id })}><bdi>{plainName(one.name)}</bdi></Toggle>)}
          </Toggles>
        )}
      <div className="explore__tools">
        {source.feeds.length > 1 && (
          <Toggles line label={t("discover.feed.label")}>
            {source.feeds.map((feed) => <Toggle key={feed} on={feed === kind} onClick={() => choose({ kind: feed })}>{t(`discover.feed.${feed}`)}</Toggle>)}
          </Toggles>
        )}
        <ViewPicker view={view} onChange={setView} />
      </div>

      {busy && items.length === 0 && <WorkGridSkeleton view={view} />}
      {items.length > 0 && (
        <WorkGrid view={view} label={list}>
          {items.map((item) => <ResultCard key={keyOf(item)} result={item} />)}
        </WorkGrid>
      )}
      {problem !== null && <Notice kind="problem" action={<Button onClick={() => void load(page + 1)}>{t("reader.retry")}</Button>}>{problem}</Notice>}
      {!busy && problem === null && items.length === 0 && <Empty title={t("discover.empty")} />}
      {items.length > 0 && problem === null && (hasMore
        ? <Button className="browse__more" busy={busy} onClick={() => void load(page + 1)}>{t("discover.loadMore")}</Button>
        : <p className="browse__end">{t("discover.end")}</p>)}
    </section>
  );
}
