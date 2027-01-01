import type { ShelfEntry } from "@/api/types";

/** A work on the shelf; or one you only follow, which is here for its new chapters alone. */
export type Entry = ShelfEntry & { offShelf?: true };

/** Two of these keep the name they always had in the address: "saved" is not started, "completed" is finished. */
export const TABS = ["all", "reading", "new", "saved", "completed", "shelves"] as const;
export const SORTS = ["added", "last_read", "title", "progress", "size"] as const;
export const ONLY = ["downloaded", "favorites", "pinned"] as const;
export type Tab = (typeof TABS)[number];
export type Sort = (typeof SORTS)[number];
export type Only = (typeof ONLY)[number];

/** What is being looked at. It lives in the address, so it can be linked to and is there again after Back or a reload. */
export type Choice = { tab: Tab; sort: Sort; only: readonly Only[]; tags: readonly string[]; find: string };

const one = <T extends string>(all: readonly T[], value: string | null): T | undefined => all.find((name) => name === value);

export function readChoice(params: URLSearchParams): Choice {
  const view = params.get("view");
  // Downloaded, favourites and pinned used to be views of their own, and links to them are still about.
  const before = one(ONLY, view);
  return {
    tab: one(TABS, view) ?? "all",
    sort: one(SORTS, params.get("sort")) ?? "added",
    only: ONLY.filter((name) => name === before || params.getAll("only").includes(name)),
    tags: [...new Set(params.getAll("tag"))],
    find: params.get("q") ?? "",
  };
}

export function writeChoice({ tab, sort, only, tags, find }: Choice): URLSearchParams {
  return new URLSearchParams([
    ...(tab === "all" ? [] : [["view", tab]]),
    ...(find.trim() === "" ? [] : [["q", find]]),
    ...(sort === "added" ? [] : [["sort", sort]]),
    ...only.map((name) => ["only", name]),
    ...tags.map((id) => ["tag", id]),
  ]);
}

/** Finished by hand, or read to its last chapter; a new chapter brings the second kind back to Reading. */
export const isFinished = (entry: ShelfEntry) => entry.completed_at !== null || entry.read_fraction >= 1;
export const isStarted = (entry: ShelfEntry) => entry.last_read_at !== null || entry.read_fraction > 0;

const IN: Record<Tab, (entry: ShelfEntry) => boolean> = {
  all: () => true,
  reading: (entry) => !isFinished(entry) && isStarted(entry),
  new: (entry) => (entry.new_chapters ?? 0) > 0,
  saved: (entry) => !isFinished(entry) && !isStarted(entry),
  completed: isFinished,
  shelves: () => false,
};
const KEEPS: Record<Only, (entry: ShelfEntry) => boolean> = {
  downloaded: (entry) => (entry.downloaded_units ?? 0) > 0,
  favorites: (entry) => entry.is_favorite,
  pinned: (entry) => entry.is_pinned,
};
export const inTab = (entry: Entry, tab: Tab) => IN[tab](entry) && (!entry.offShelf || tab === "new");

/** The same letters however they are written, as the library compares them (`text/arabic.py`, normalize_loose). */
export const fold = (text: string) => text.normalize("NFKC")
  .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
  .replace(/[أإآٱ]/g, "ا").replace(/[ىی]/g, "ي").replace(/ک/g, "ك").replace(/ة/g, "ه")
  .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) & 15))
  .toLowerCase().replace(/\s+/g, " ").trim();

/** What the filters and the find field leave. `named` are works the library knows by another name that fits. */
export function pick(entries: readonly Entry[], { only, tags, find }: Pick<Choice, "only" | "tags" | "find">, named?: ReadonlySet<string>): Entry[] {
  const words = fold(find).split(" ").filter(Boolean);
  return entries.filter((entry) => only.every((name) => KEEPS[name](entry))
    && tags.every((id) => entry.tag_ids?.includes(id))
    && (words.length === 0 || named?.has(entry.work_id) || includesAll(fold(entry.title), words)));
}
const includesAll = (title: string, words: readonly string[]) => words.every((word) => title.includes(word));

/** "Added" is the library's own order, pinned first; among new chapters the newest stand first instead. */
export function arrange(entries: readonly Entry[], sort: Sort, tab: Tab, language: string): readonly Entry[] {
  const late = (a: string | null | undefined, b: string | null | undefined) => (b ?? "").localeCompare(a ?? "");
  const titles = new Intl.Collator(language, { numeric: true });
  const by: Record<Sort, ((a: ShelfEntry, b: ShelfEntry) => number) | null> = {
    added: tab === "new" ? (a, b) => late(a.newest_chapter_at, b.newest_chapter_at) : null,
    last_read: (a, b) => late(a.last_read_at, b.last_read_at),
    title: (a, b) => titles.compare(a.title, b.title),
    progress: (a, b) => b.read_fraction - a.read_fraction,
    size: (a, b) => b.total_bytes - a.total_bytes,
  };
  const order = by[sort];
  return order === null ? entries : [...entries].sort(order);
}
