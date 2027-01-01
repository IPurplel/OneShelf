import { api, apiFetch } from "@/api/client";
import type { WorkDetails } from "@/api/types";
import { type HeldPage, holdPage, refusedFor } from "./pageImage";
import { mayHavePages, type TrackKind, trackKind, type UnitContext } from "./unitContext";
import type { ProgressState } from "./useProgress";

export type Page = { index: number; label: string | null; url: string | null };
export type PagesResponse = { reading_unit_id: string; pages: Page[] };

/** Page lists are a few kilobytes each; pages are not, so only the chapters beside this one keep any. */
export const MAX_LISTS = 12;
export const MAX_PAGE_CHAPTERS = 3;
export const MAX_PAGES_AHEAD = 3;
export const MAX_BYTES = 24 * 1024 * 1024;
/** A list or a Work older than this is shown at once and asked for again behind it. */
export const FRESH_MS = 5 * 60_000;
/** A chapter that could not be warmed is not tried again at every page turn. */
const FAILED_MS = 60_000;
/** Between two screens of one Work nobody holds it for a moment. */
const LEFT_MS = 3000;

type Chapter = {
  pages: Page[] | null;
  pagesAt: number;
  progress: ProgressState | null;
  held: Map<number, HeldPage>;
  failedAt: number;
};
type Asked = { answer: Promise<Page[]>; controller: AbortController };
type Warming = { unitId: string; pages: number; controller: AbortController };

/** Someone who asked their browser to save data does not want pages they may never open. */
function savesData(): boolean {
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/**
 * The chapters around the one being read, kept while their Work is open (§26.18).
 *
 * Changing chapter was a chain of requests ending in a picture. What this Work's chapters have in common is asked
 * once, and the next chapter's page list, position and first pages are here, decoded, before they are asked for.
 *
 * It is a memory and not a source of truth: a position read from it is confirmed by the library behind it, old
 * lists are asked for again, everything is keyed by chapter, and it is emptied when the Work is left. Warming goes
 * only through prefetches (`?prefetch=1`), which the server refuses while a source is under pressure; the page
 * list of a warmed chapter is asked for after its first page, when the server already has it.
 */
export class ChapterMemory {
  private work: string | null = null;
  private chapters = new Map<string, Chapter>();          // the least recently used first
  private lists = new Map<string, Asked>();
  private kinds = new Map<string, TrackKind>();
  private shown: { workId: string; trackId: string; data: WorkDetails; at: number } | null = null;
  private reading: string | null = null;
  private warming: Warming | null = null;
  private refusedUntil = 0;
  private holders = 0;
  private left: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private version = 0;

  // -- the Work --------------------------------------------------------------------------------------

  /** A screen of this Work is open. Another Work empties the memory; so does leaving this one. */
  hold(workId: string): () => void {
    if (this.work !== workId) {
      this.clear();
      this.work = workId;
    }
    if (this.left !== null) clearTimeout(this.left);
    this.left = null;
    this.holders += 1;
    let held = true;
    return () => {
      if (!held || this.work !== workId) return;
      held = false;
      this.holders -= 1;
      if (this.holders > 0) return;
      this.left = setTimeout(() => this.clear(), LEFT_MS);
    };
  }

  clear(): void {
    if (this.left !== null) clearTimeout(this.left);
    this.left = null;
    this.holders = 0;
    this.stopWarming();
    for (const chapter of this.chapters.values()) this.release(chapter);
    this.chapters = new Map();
    for (const unitId of [...this.lists.keys()]) this.dropList(unitId);
    this.kinds = new Map();
    this.shown = null;
    this.work = null;
    this.reading = null;
    this.refusedUntil = 0;
  }

  details(workId: string | null, trackId: string | null): { data: WorkDetails; at: number } | null {
    return this.shown !== null && this.shown.workId === workId && this.shown.trackId === trackId ? this.shown : null;
  }

  rememberDetails(workId: string, trackId: string, data: WorkDetails): void {
    if (this.work !== workId) return;                    // answered after its Work was left
    this.shown = { workId, trackId, data, at: Date.now() };
    this.changed();
  }

  /** Something about the Work changed: it is still shown, and asked for again when it next matters. */
  detailsChanged(): void {
    if (this.shown !== null) this.shown = { ...this.shown, at: 0 };
  }

  kind(trackId: string): TrackKind | undefined { return this.kinds.get(trackId); }

  learn(context: UnitContext): void {
    const kind = trackKind(context, this.kinds.get(context.track_id));
    if (kind !== null) this.kinds.set(context.track_id, kind);
    else if (context.kind === "download" || context.kind === "external") this.kinds.delete(context.track_id);
  }

  // -- a chapter -------------------------------------------------------------------------------------

  /** The chapter on screen: never emptied, and what was being got ready for any other chapter makes room for it. */
  read(unitId: string): void {
    this.reading = unitId;
    this.touch(unitId);
    if (this.warming === null) return;
    if (this.warming.unitId === unitId) this.warming.pages = 1;      // its page is on its way: no second request
    else this.stopWarming();
  }

  /**
   * The chapter is not on screen any more. What is still being asked for it is given up and not only ignored: it
   * holds a place in the queue in front of the source, which whatever is opened next would have to wait behind.
   */
  leave(unitId: string): void {
    if (this.reading === unitId) this.reading = null;
    if (this.warming?.unitId === unitId) this.stopWarming();
    this.dropList(unitId);
  }

  pages(unitId: string): Page[] | null { return this.chapters.get(unitId)?.pages ?? null; }

  pagesFresh(unitId: string): boolean {
    const chapter = this.chapters.get(unitId);
    return chapter !== undefined && chapter.pages !== null && Date.now() - chapter.pagesAt < FRESH_MS;
  }

  /** Ask for a chapter's page list, once however many want it. A list that did not change stays the same object. */
  loadPages(unitId: string): Promise<Page[]> {
    const running = this.lists.get(unitId);
    if (running !== undefined) return running.answer;
    const work = this.work;
    const controller = new AbortController();
    const path = `/api/reader/units/${unitId}/pages`;
    const answer = api.get<PagesResponse>(path, undefined, controller.signal).then((answer) => {
      if (this.work !== work) return answer.pages;
      const chapter = this.touch(unitId);
      if (chapter.pages === null || !samePages(chapter.pages, answer.pages)) chapter.pages = answer.pages;
      chapter.pagesAt = Date.now();
      this.trimLists();
      this.changed();
      return chapter.pages;
    }).finally(() => { if (this.lists.get(unitId)?.controller === controller) this.lists.delete(unitId); });
    this.lists.set(unitId, { answer, controller });
    return answer;
  }

  private dropList(unitId: string): void {
    this.lists.get(unitId)?.controller.abort();
    this.lists.delete(unitId);
  }

  progress(unitId: string): ProgressState | null { return this.chapters.get(unitId)?.progress ?? null; }

  rememberProgress(unitId: string, state: ProgressState): void {
    this.touch(unitId).progress = state;
    this.trimLists();
  }

  /** Take over a page that was on screen, so that going back to its chapter paints it again at once. */
  keepLeft(unitId: string, page: number, held: HeldPage): void {
    const chapter = this.chapters.get(unitId);
    if (chapter === undefined || chapter.held.has(page) || this.work === null) URL.revokeObjectURL(held.url);
    else this.keep(unitId, chapter, page, held);
  }

  page(unitId: string, index: number): HeldPage | undefined { return this.chapters.get(unitId)?.held.get(index); }

  // -- getting a chapter ready ----------------------------------------------------------------------

  /** Whether nothing more is to be waited for before this chapter can open: its first page is here, or cannot be had now. */
  settled(unitId: string): boolean {
    const chapter = this.chapters.get(unitId);
    return !this.warmable(unitId) || this.kinds.get(this.shown?.trackId ?? "")?.text === true
      || (chapter !== undefined && (chapter.held.size > 0 || Date.now() - chapter.failedAt < FAILED_MS));
  }

  /** Have the page a chapter would open on, and up to `pages` from there, ready in this browser. */
  warm(unitId: string, pages = 1): void {
    const wanted = Math.min(Math.max(1, pages), MAX_PAGES_AHEAD);
    if (unitId === this.reading || !this.warmable(unitId)) return;
    const chapter = this.chapters.get(unitId);
    if (chapter !== undefined && Date.now() - chapter.failedAt < FAILED_MS) return;
    if (this.warming?.unitId === unitId) {
      this.warming.pages = Math.max(this.warming.pages, wanted);
      return;
    }
    if (chapter !== undefined && chapter.pages !== null && this.missing(chapter, wanted).length === 0) return;
    this.stopWarming();                                   // one chapter at a time: the latest wish is the one that counts
    const warming: Warming = { unitId, pages: wanted, controller: new AbortController() };
    this.warming = warming;
    void this.fill(warming).catch(() => {
      if (!warming.controller.signal.aborted) this.touch(unitId).failedAt = Date.now();
    }).finally(() => {
      if (this.warming !== warming) return;
      this.warming = null;
      this.changed();
    });
  }

  private warmable(unitId: string): boolean {
    if (savesData() || Date.now() < this.refusedUntil) return false;
    if (this.shown === null) return true;
    const unit = this.shown.data.units.find((candidate) => candidate.id === unitId);
    return unit !== undefined && mayHavePages(this.shown.data, unit);
  }

  private stopWarming(): void {
    const stopped = this.warming;
    if (stopped === null) return;
    this.warming = null;
    stopped.controller.abort();
    if (stopped.unitId !== this.reading) this.dropList(stopped.unitId);
  }

  private async fill(warming: Warming): Promise<void> {
    const { unitId, controller: { signal } } = warming;
    const chapter = this.touch(unitId);
    const trackId = this.shown?.trackId;
    if (trackId !== undefined && !this.kinds.has(trackId)) {
      // The library knows without asking the source whether this track has pages at all, or text, or only files.
      const context = await api.get<UnitContext>(`/api/reader/units/${unitId}/context`);
      if (signal.aborted) return;
      this.learn(context);
    }
    if (trackId !== undefined && this.kinds.get(trackId)?.text !== false) return;
    if (chapter.progress === null) {
      // Where it would open: a chapter left half way opens there, and that is the page worth having.
      const state = await api.get<ProgressState>(`/api/reader/units/${unitId}/progress`).catch(() => null);
      if (signal.aborted) return;
      chapter.progress ??= state;
    }
    for (let room = true; room;) {
      const page = this.missing(chapter, warming.pages)[0];
      if (page !== undefined) {
        const response = await apiFetch(`/api/reader/units/${unitId}/pages/${page}?prefetch=1`,
                                     { credentials: "same-origin", signal, priority: "low" } as RequestInit);
        const wait = refusedFor(response);
        if (wait !== null) {
          this.refusedUntil = Date.now() + wait * 1000;
          return;
        }
        if (response.status !== 200) throw new Error(`page ${page}: HTTP ${response.status}`);
        const held = await holdPage(await response.blob());
        if (held === null) throw new Error(`page ${page}: not a picture this browser draws`);
        if (signal.aborted) {
          URL.revokeObjectURL(held.url);
          return;
        }
        room = this.keep(unitId, chapter, page, held);
        // Larger than what may be kept: as good as not to be had, or it would be fetched again at every page turn.
        if (!room && chapter.held.size === 0) chapter.failedAt = Date.now();
        this.changed();
      }
      if (chapter.pages === null) {
        await this.loadPages(unitId);
        if (signal.aborted) return;
      } else if (page === undefined) {
        return;
      }
    }
  }

  /** The pages from where a chapter opens that are not here yet. Before its list is known, only the first. */
  private missing(chapter: Chapter, wanted: number): number[] {
    const count = chapter.pages?.length ?? null;
    const first = (count === null ? storedPage(chapter.progress) : openingSlot(chapter.progress, count) + 1);
    const last = count === null ? first : Math.min(count, first + wanted - 1);
    const pages: number[] = [];
    for (let page = first; page <= last; page += 1) if (!chapter.held.has(page)) pages.push(page);
    return pages;
  }

  /** Whether there was room for it. */
  private keep(unitId: string, chapter: Chapter, page: number, held: HeldPage): boolean {
    chapter.held.set(page, held);
    // Room is made from the chapters used longest ago; never from the one being read, whose pages are on screen.
    for (const [other, candidate] of this.chapters) {
      if (this.within()) return true;
      if (other !== unitId && other !== this.reading) this.release(candidate);
    }
    if (this.within() || unitId === this.reading) return true;
    URL.revokeObjectURL(held.url);
    chapter.held.delete(page);
    return false;
  }

  private within(): boolean {
    const holding = [...this.chapters.values()].filter((chapter) => chapter.held.size > 0);
    const bytes = holding.reduce((sum, chapter) => sum + [...chapter.held.values()].reduce((n, page) => n + page.bytes, 0), 0);
    return holding.length <= MAX_PAGE_CHAPTERS && bytes <= MAX_BYTES;
  }

  private touch(unitId: string): Chapter {
    const chapter = this.chapters.get(unitId)
      ?? { pages: null, pagesAt: 0, progress: null, held: new Map<number, HeldPage>(), failedAt: 0 };
    this.chapters.delete(unitId);
    this.chapters.set(unitId, chapter);
    return chapter;
  }

  private trimLists(): void {
    for (const [unitId, chapter] of this.chapters) {
      if (this.chapters.size <= MAX_LISTS) return;
      if (unitId === this.reading || unitId === this.warming?.unitId) continue;
      this.release(chapter);
      this.chapters.delete(unitId);
    }
  }

  private release(chapter: Chapter): void {
    for (const page of chapter.held.values()) URL.revokeObjectURL(page.url);
    chapter.held.clear();
  }

  // -- telling the reader ---------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = (): number => this.version;

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

function samePages(a: Page[], b: Page[]): boolean {
  return a.length === b.length && a.every((page, slot) => page.index === b[slot]!.index && page.label === b[slot]!.label);
}

function storedPage(progress: ProgressState | null): number {
  const page = (progress?.locator as { page?: unknown } | null | undefined)?.page;
  return typeof page === "number" && page >= 1 ? Math.floor(page) : 1;
}

/** The slot a chapter of `count` pages opens on: where it was left, clamped, since an older list may have been longer. */
export function openingSlot(progress: ProgressState | null, count: number): number {
  return Math.min(Math.max(0, storedPage(progress) - 1), Math.max(0, count - 1));
}

export const chapters = new ChapterMemory();
