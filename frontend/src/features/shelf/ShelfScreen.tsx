import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { useResource } from "@/api/useApi";
import { Icon } from "@/components/Icon";
import { LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { ModalSurface } from "@/components/ModalSurface";
import { ViewPicker, WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { useWorkView } from "@/lib/workView";

import type { ShelfEntry, ShelfResponse } from "@/api/types";
import { useCardLine, WorkCard, type CardWork } from "@/components/WorkCard";
import { RemoveFromShelf } from "./RemoveFromShelf";
import type { RemovalSummary } from "./RemoveFromShelf";
import { api } from "@/api/client";
import { useI18n } from "@/i18n/i18n";
import { useLive } from "@/app/live";
import type { StringKey } from "@/i18n/strings";
import { handleTabKeys } from "@/components/tabKeyboard";
import { TagsDrawer } from "./TagsDrawer";
import { type Deleted, useFileDeletion } from "@/features/files/useFileDeletion";
import { bytes, isolate } from "@/lib/format";
import { MyShelves } from "./MyShelves";
import "./shelf.css";

const VIEWS: { id: string; labelKey: StringKey }[] = [
  { id: "all", labelKey: "shelf.view.all" },
  { id: "saved", labelKey: "shelf.view.saved" },
  { id: "downloaded", labelKey: "shelf.view.downloaded" },
  { id: "reading", labelKey: "shelf.view.reading" },
  { id: "completed", labelKey: "shelf.view.completed" },
  { id: "favorites", labelKey: "shelf.view.favorites" },
  { id: "pinned", labelKey: "shelf.view.pinned" },
];

/**
 * My Shelf (Master §22, §32.9): the strongest extension of the bookshelf motif after Home.
 * Search here is local only — it never reaches a source (§22, §7).
 */
export function ShelfScreen() {
  const { t, language, tn, errorText } = useI18n();
  const cardLine = useCardLine();
  // The view lives in the address, so "Downloaded" can be linked to and survives a reload.
  const [params, setParams] = useSearchParams();
  const requested = params.get("view");
  const view = VIEWS.some((candidate) => candidate.id === requested) ? requested! : "all";
  const setView = (next: string) => setParams(next === "all" ? {} : { view: next }, { replace: true });
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useWorkView();
  const [sort, setSort] = useState<"added" | "title" | "last_read" | "progress" | "size">("added");
  const [removing, setRemoving] = useState<{ summary: RemovalSummary; title: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchRemoveConfirm, setBatchRemoveConfirm] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const searchTerm = query.trim();
  const activeView = searchTerm ? "all" : view;
  const { data, error, loading, reload } = useResource<ShelfResponse>("/api/shelf",
    searchTerm ? { q: searchTerm } : { view });
  // A finished download or a change made elsewhere shows here without a refresh.
  useLive(["shelf.changed", "download.batch"], reload);

  /**
   * §32.9: sorting is the screen's own work. The shelf arrives whole and local, so reordering it needs
   * no second request — and "added" is the order the library already gave, left exactly as it came.
   */
  const entries = useMemo(() => {
    const rows = data?.entries ?? [];
    if (sort === "added") return rows;
    const sorted = [...rows];
    if (sort === "title") return sorted.sort((a, b) => a.title.localeCompare(b.title, language));
    if (sort === "last_read") return sorted.sort((a, b) => (b.last_read_at ?? "").localeCompare(a.last_read_at ?? ""));
    if (sort === "progress") return sorted.sort((a, b) => b.read_fraction - a.read_fraction);
    if (sort === "size") return sorted.sort((a, b) => b.total_bytes - a.total_bytes);
    return rows;
  }, [data, sort, language]);

  const visibleWorkIds = useMemo(() => new Set(entries.map((e) => e.work_id)), [entries]);

  useEffect(() => {
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => visibleWorkIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [activeView, searchTerm, visibleWorkIds]);

  const toggleSelect = useCallback((workId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(workId)) next.delete(workId); else next.add(workId);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(entries.map((e) => e.work_id)));
  }, [entries]);

  const exitBatch = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  /** How far along it is; on Downloaded, where the question is room, also what it takes. */
  const lineOf = (entry: ShelfEntry) => {
    const what = cardLine(cardWork(entry));
    const kept = activeView === "downloaded" && (entry.downloaded_units ?? 0) > 0 ? isolate(bytes(entry.total_bytes)) : "";
    return what && kept ? t("card.and", { first: what, second: kept }) : what || kept;
  };

  const deletion = useFileDeletion(() => { exitBatch(); reload(); });
  const offline = entries.filter((entry) => (entry.downloaded_units ?? 0) > 0);
  const offlineBytes = offline.reduce((sum, entry) => sum + entry.total_bytes, 0);
  const selectedOffline = offline.filter((entry) => selected.has(entry.work_id));

  const askDeleteWork = (entry: ShelfEntry) => deletion.ask({
    title: t("files.delete.workTitle", { title: entry.title }),
    body: tn("files.delete.workBody", entry.downloaded_units ?? 0, { size: isolate(bytes(entry.total_bytes)) }),
    run: () => api.delete<Deleted>(`/api/works/${entry.work_id}/files`),
  });

  const askDeleteSelected = () => deletion.ask({
    title: tn("files.delete.worksTitle", selectedOffline.length),
    body: t("files.delete.worksBody", {
      size: isolate(bytes(selectedOffline.reduce((sum, entry) => sum + entry.total_bytes, 0))) }),
    run: () => api.post<Deleted>("/api/shelf/batch", {
      work_ids: selectedOffline.map((entry) => entry.work_id), action: "delete_files" }),
  });

  const batchAction = useCallback(async (action: string) => {
    if (selected.size === 0) return;
    setBatchBusy(true);
    setProblem(null);
    try {
      await api.post("/api/shelf/batch", { work_ids: [...selected], action });
      exitBatch();
      reload();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBatchBusy(false);
    }
  }, [selected, exitBatch, reload, t]);

  /** The same removal a work's own page offers, from a row, with the same facts and the same words. */
  const startRemoval = async (work_id: string, title: string) => {
    setProblem(null);
    try {
      const summary = await api.get<RemovalSummary>(`/api/shelf/${work_id}/removal-summary`);
      if (summary.files === 0 && !summary.has_progress) {
        await api.delete(`/api/shelf/${work_id}?delete_files=false`);
        reload();
        return;
      }
      setRemoving({ summary, title });
    } catch (error) {
      setProblem(errorText(error));
    }
  };

  const remove = async (summary: RemovalSummary, deleteFiles: boolean) => {
    setRemoving(null);
    setProblem(null);
    try {
      await api.delete(`/api/shelf/${summary.work_id}?delete_files=${deleteFiles}`);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      reload();
    }
  };

  return (
    <section className="screen">
      <h1 className="screen__title">{t("shelf.title")}</h1>
      <MyShelves />

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label={t("shelf.views")} onKeyDown={handleTabKeys}>
          {VIEWS.map((candidate) => (
            <button key={candidate.id} type="button" role="tab" className="tabs__tab"
                    id={`shelf-tab-${candidate.id}`} aria-controls="shelf-tabpanel"
                    aria-selected={activeView === candidate.id}
                    tabIndex={activeView === candidate.id ? 0 : -1}
                    onClick={() => { setView(candidate.id); setQuery(""); }}>
              {t(candidate.labelKey)}
            </button>
          ))}
        </div>
        <div className="toolbar__end">
          <input type="search" className="field" aria-label={t("shelf.search")} placeholder={t("shelf.search")}
                 value={query} onChange={(event) => setQuery(event.target.value)} />
          <select className="field" aria-label={t("shelf.sort")} value={sort}
                  onChange={(event) => setSort(event.target.value as typeof sort)}>
            <option value="added">{t("shelf.sort.added")}</option>
            <option value="title">{t("shelf.sort.title")}</option>
            <option value="last_read">{t("shelf.sort.lastRead")}</option>
            <option value="progress">{t("shelf.sort.progress")}</option>
            <option value="size">{t("shelf.sort.size")}</option>
          </select>
          <ViewPicker view={layout} onChange={setLayout} />
          <button type="button" className="chip" onClick={() => setTagsOpen(true)}>
            <Icon name="tag" size={18} />{t("tags.title")}
          </button>
          {!selecting && entries.length > 0 && (
            <button type="button" className="chip" onClick={() => setSelecting(true)}>
              {t("shelf.batch.select")}
            </button>
          )}
        </div>
      </div>

      {selecting && (
        <div className="toolbar toolbar--batch" role="toolbar" aria-label={t("shelf.batch.actions")}>
          <span className="toolbar__count">{tn("shelf.batch.selected", selected.size)}</span>
          <button type="button" className="chip" onClick={selectAll}>{t("shelf.batch.selectAll")}</button>
          <button type="button" className="chip" disabled={batchBusy || selected.size === 0}
                  onClick={() => void batchAction("favorite")}>{t("shelf.batch.favorite")}</button>
          <button type="button" className="chip" disabled={batchBusy || selected.size === 0}
                  onClick={() => void batchAction("unfavorite")}>{t("shelf.batch.unfavorite")}</button>
          <button type="button" className="chip" disabled={batchBusy || selected.size === 0}
                  onClick={() => void batchAction("complete")}>{t("shelf.batch.complete")}</button>
          <button type="button" className="chip chip--danger" disabled={batchBusy || selectedOffline.length === 0}
                  onClick={askDeleteSelected}>
            <Icon name="trash" size={16} />{t("files.delete.workAction")}
          </button>
          <button type="button" className="chip chip--danger" disabled={batchBusy || selected.size === 0}
                  onClick={() => setBatchRemoveConfirm(true)}>{t("shelf.batch.remove")}</button>
          <button type="button" className="chip" onClick={exitBatch}>{t("common.cancel")}</button>
        </div>
      )}

      {/* How much the downloads take, and the one step that frees it, where the downloads are listed. */}
      {activeView === "downloaded" && offline.length > 0 && (
        <div className="files__summary" role="status">
          <span><Icon name="storage" size={18} />
            {tn("files.summary", offline.length, { size: isolate(bytes(offlineBytes)) })}</span>
          {!selecting && (
            <button type="button" className="button" onClick={() => setSelecting(true)}>
              <Icon name="trash" size={16} />{t("files.freeUp")}
            </button>
          )}
          {selecting && <p className="files__hint">{t("files.freeUpHint")}</p>}
        </div>
      )}

      {error !== null && <><p className="notice notice--problem" role="alert">{error === "offline" ? t("state.offline") : error}</p>
        <button type="button" className="button" onClick={reload}>{t("reader.retry")}</button></>}
      {problem !== null && <p className="notice notice--problem" role="alert">{problem}</p>}
      {/* Only the first load shows a placeholder; a live refresh keeps the shelf where it is. */}
      {loading && data === null && <WorkGridSkeleton view={layout} />}

      <div role="tabpanel" id="shelf-tabpanel" aria-labelledby={`shelf-tab-${activeView}`} tabIndex={0}>
        {entries.length === 0 && data !== null && !loading && (
          <Empty title={t(searchTerm ? "shelf.searchEmpty" : "shelf.empty")}
                 action={searchTerm ? undefined
                   : activeView === "all" ? <LinkButton variant="primary" to="/discover">{t("home.start.search")}</LinkButton>
                   : activeView === "downloaded" ? <LinkButton variant="primary" to="/downloads">{t("nav.downloads")}</LinkButton> : undefined} />
        )}
        {entries.length > 0 && (
          <WorkGrid view={layout} label={t("shelf.title")}>
            {entries.map((entry) => (
              <WorkCard key={entry.work_id} work={cardWork(entry)} line={lineOf(entry)}
                        chosen={selected.has(entry.work_id)}
                        onChoose={selecting ? () => toggleSelect(entry.work_id) : undefined}
                        menu={[
                          ...((entry.downloaded_units ?? 0) > 0
                            ? [{ label: t("files.delete.workAction"), icon: "trash", onSelect: () => askDeleteWork(entry) } as const] : []),
                          { label: t("shelf.remove.action"), icon: "close", onSelect: () => void startRemoval(entry.work_id, entry.title) },
                        ]} />
            ))}
          </WorkGrid>
        )}
      </div>

      {deletion.dialog}

      {removing !== null && (
        <RemoveFromShelf title={removing.title} summary={removing.summary}
                         onKeep={() => void remove(removing.summary, false)}
                         onDelete={() => void remove(removing.summary, true)}
                         onCancel={() => setRemoving(null)} />
      )}

      {batchRemoveConfirm && (
        <ModalSurface className="dialog" title={t("shelf.batch.removeTitle", { count: selected.size })}
                      onClose={() => setBatchRemoveConfirm(false)}>
          <p className="dialog__body">{t("shelf.batch.removeBody", { count: selected.size })}</p>
          <div className="dialog__actions">
            <button type="button" className="button" onClick={() => setBatchRemoveConfirm(false)}>{t("common.cancel")}</button>
            <button type="button" className="button button--danger" disabled={batchBusy}
                    onClick={() => { setBatchRemoveConfirm(false); void batchAction("remove"); }}>
              {t("shelf.batch.remove")}
            </button>
          </div>
        </ModalSurface>
      )}

      {tagsOpen && <TagsDrawer onClose={() => setTagsOpen(false)} />}
    </section>
  );
}

function cardWork(entry: ShelfEntry): CardWork {
  return { work_id: entry.work_id, title: entry.title, cover_url: entry.cover_url, content_type: entry.content_type, fraction: entry.read_fraction };
}
