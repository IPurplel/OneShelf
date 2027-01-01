/** Which works a tab, a filter or a word on the shelf leaves (Master §22, §32.9). */
import { describe, expect, it } from "vitest";

import type { ShelfEntry } from "@/api/types";
import { arrange, fold, inTab, pick, readChoice, TABS, writeChoice } from "./choice";

const entry = (title: string, more: Partial<ShelfEntry> = {}): ShelfEntry => ({
  work_id: title, title, added_at: "2026-01-01", is_favorite: false, is_pinned: false, completed_at: null,
  releases_since_completion: 0, last_read_at: null, read_fraction: 0, total_bytes: 0, tag_ids: [], ...more,
});
const tabsOf = (work: ShelfEntry) => TABS.filter((tab) => inTab(work, tab));
const read = "2026-12-01T10:00:00+00:00";

describe("the tabs", () => {
  it.each([
    ["nothing read", {}, ["all", "saved"]],
    ["something read", { last_read_at: read, read_fraction: 0.3 }, ["all", "reading"]],
    ["read to the last chapter", { last_read_at: read, read_fraction: 1 }, ["all", "completed"]],
    ["finished by hand without reading it here", { completed_at: read }, ["all", "completed"]],
    ["finished, with a new chapter since", { completed_at: read, new_chapters: 1 }, ["all", "new", "completed"]],
    ["opened a moment ago", { last_read_at: read }, ["all", "reading"]],
  ] as const)("put a work with %s where it belongs", (_name, more, tabs) => expect(tabsOf(entry("x", more))).toEqual(tabs));
});

describe("the address", () => {
  it("says everything that was chosen, and nothing that was not", () => {
    const choice = { tab: "reading", sort: "title", only: ["downloaded", "pinned"], tags: ["t1", "t2"], find: "sea" } as const;
    expect(readChoice(writeChoice(choice))).toEqual(choice);
    expect(writeChoice(readChoice(new URLSearchParams("view=nonsense&sort=nonsense&only=nonsense"))).toString()).toBe("");
  });
  it.each(["downloaded", "favorites", "pinned"])("still opens what was the view %s", (view) =>
    expect(readChoice(new URLSearchParams({ view }))).toMatchObject({ tab: "all", only: [view] }));
});

describe("finding", () => {
  const shelf = [entry("مدرسة الأبطال"), entry("The Sea of Glass", { is_pinned: true }), entry("Glass Garden", { tag_ids: ["t1"] })];
  const found = (find: string, named?: Set<string>) => pick(shelf, { only: [], tags: [], find }, named).map(({ title }) => title);
  it.each(["مدرسه", "الابطال", "مَدْرَسَة"])("knows %s however it is written", (word) => expect(found(word)).toEqual(["مدرسة الأبطال"]));
  it("wants every word, in any order", () => {
    expect(found("glass")).toEqual(["The Sea of Glass", "Glass Garden"]);
    expect(found("glass  SEA")).toEqual(["The Sea of Glass"]);
  });
  it("adds the works the library knows by another name", () => expect(found("verre", new Set(["Glass Garden"]))).toEqual(["Glass Garden"]));
  it("stays inside the filters", () => {
    expect(pick(shelf, { only: ["pinned"], tags: [], find: "glass" }).map(({ title }) => title)).toEqual(["The Sea of Glass"]);
    expect(pick(shelf, { only: [], tags: ["t1"], find: "" }).map(({ title }) => title)).toEqual(["Glass Garden"]);
    expect(pick(shelf, { only: ["pinned"], tags: ["t1"], find: "" })).toEqual([]);
  });
  it("reads digits of either kind", () => expect(fold("الجزء ١٢")).toBe("الجزء 12"));
});

describe("the order", () => {
  const shelf = [entry("Part 10", { total_bytes: 1, newest_chapter_at: "2026-12-01" }), entry("Part 9", { total_bytes: 3, newest_chapter_at: "2026-12-30", last_read_at: read }), entry("Apple", { read_fraction: 0.9 })];
  const order = (...[sort, tab = "all"]: [Parameters<typeof arrange>[1], Parameters<typeof arrange>[2]?]) => arrange(shelf, sort, tab, "en").map(({ title }) => title);
  it("is the library's own until another is chosen", () => expect(order("added")).toEqual(["Part 10", "Part 9", "Apple"]));
  it("counts numbers in titles as numbers", () => expect(order("title")).toEqual(["Apple", "Part 9", "Part 10"]));
  it("puts the newest first among new chapters", () => expect(order("added", "new")).toEqual(["Part 9", "Part 10", "Apple"]));
  it("goes by size, by reading and by progress", () => {
    expect(order("size")[0]).toBe("Part 9");
    expect(order("last_read")[0]).toBe("Part 9");
    expect(order("progress")[0]).toBe("Apple");
  });
});
