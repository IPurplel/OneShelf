import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WorkDetails } from "@/api/types";
import { ChapterMemory, MAX_BYTES, MAX_LISTS, MAX_PAGE_CHAPTERS } from "./chapterMemory";

const unit = (n: number, more = {}) => ({ id: `u${n}`, title: `Chapter ${n}`, order: n, formats: [], availability: "available", ...more });
const details = (count = 6, more = {}) => ({
  work: { id: "w" }, selected_track_id: "t", tracks: [{ id: "t", kind: "source", availability: "available", ...more }],
  units: Array.from({ length: count }, (_, i) => unit(i + 1)) }) as unknown as WorkDetails;

let calls: string[];
let revoked: string[];
let answers: Record<string, () => Response | Promise<Response>>;
const json = (body: unknown) => Response.json(body);
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  revoked = [];
  answers = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const answer = answers[url];
    if (answer !== undefined) return answer();
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (url.endsWith("/context")) return json({ work_id: "w", track_id: "t", formats: [], kind: "images" });
    if (url.endsWith("/progress")) return json({ read_state: "unread", fraction: 0, locator: null, revision: 0 });
    if (url.endsWith("/pages")) return json({ reading_unit_id: "u", pages: [1, 2, 3, 4, 5].map((index) => ({ index, label: null, url: null })) });
    return new Response(new Blob(["page"]));
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(url); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function memory(data = details()) {
  const held = new ChapterMemory();
  const release = held.hold("w");
  held.rememberDetails("w", "t", data);
  held.read("u1");
  return { held, release };
}

it("gets a chapter ready through a prefetch, and asks for its list only after its first page", async () => {
  const { held } = memory();
  held.warm("u2");
  await settle();
  expect(calls).toEqual(["/api/reader/units/u2/context", "/api/reader/units/u2/progress",
                         "/api/reader/units/u2/pages/1?prefetch=1", "/api/reader/units/u2/pages"]);
  expect(held.page("u2", 1)).toBeDefined();
  expect(held.pages("u2")).toHaveLength(5);
  held.warm("u2");                                              // held already: nothing is asked twice
  await settle();
  expect(calls).toHaveLength(4);
  held.warm("u2", 9);                                           // never more than three pages of one chapter
  await settle();
  expect(calls.slice(4)).toEqual(["/api/reader/units/u2/pages/2?prefetch=1", "/api/reader/units/u2/pages/3?prefetch=1"]);
});

it("gets the page ready on which the chapter would open", async () => {
  answers["/api/reader/units/u2/progress"] = () => json({ read_state: "partial", fraction: 0.6, locator: { page: 4 }, revision: 2 });
  const { held } = memory();
  held.warm("u2");
  await settle();
  expect(held.page("u2", 4)).toBeDefined();
  expect(held.page("u2", 1)).toBeUndefined();
});

it("stops at a refusal and asks nothing more until the time it named has passed", async () => {
  answers["/api/reader/units/u2/pages/1?prefetch=1"] = () => new Response(null, { status: 503, headers: { "Retry-After": "30" } });
  const { held } = memory();
  held.warm("u2");
  await settle();
  expect(calls.at(-1)).toBe("/api/reader/units/u2/pages/1?prefetch=1");      // not even the list
  const asked = calls.length;
  held.warm("u2");
  held.warm("u3");
  await vi.advanceTimersByTimeAsync(29_000);
  expect(calls).toHaveLength(asked);                            // and no timer of its own tries again
  await vi.advanceTimersByTimeAsync(1_500);
  expect(calls).toHaveLength(asked);
  delete answers["/api/reader/units/u2/pages/1?prefetch=1"];
  held.warm("u2");
  await settle();
  expect(held.page("u2", 1)).toBeDefined();
});

it("does not try a chapter again at every page turn when it could not be had", async () => {
  answers["/api/reader/units/u2/pages/1?prefetch=1"] = () => new Response(null, { status: 502 });
  const { held } = memory();
  held.warm("u2");
  await settle();
  const asked = calls.length;
  held.warm("u2");
  await settle();
  expect(calls).toHaveLength(asked);
});

it("asks for nothing when the browser saves data, for text, or for a track that has no pages", async () => {
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  memory().held.warm("u2");
  await settle();
  expect(calls).toEqual([]);
  vi.stubGlobal("navigator", {});
  memory(details(6, { delivers: false })).held.warm("u2");
  await settle();
  expect(calls).toEqual([]);
  answers["/api/reader/units/u2/context"] = () => json({ work_id: "w", track_id: "t", formats: [], kind: "text" });
  memory().held.warm("u2");
  await settle();
  expect(calls).toEqual(["/api/reader/units/u2/context"]);      // answered by the library, not by the source
});

it("gets one chapter ready at a time: the latest wish replaces the one before it", async () => {
  let open: (response: Response) => void = () => {};
  answers["/api/reader/units/u2/pages/1?prefetch=1"] = () => new Promise((resolve) => { open = resolve; });
  const { held } = memory();
  held.warm("u2");
  await settle();
  held.warm("u3");
  await settle();
  open(new Response(new Blob(["late"])));
  await settle();
  expect(held.page("u3", 1)).toBeDefined();
  expect(held.page("u2", 1)).toBeUndefined();
});

it("keeps few chapters with pages, few lists, and never drops what is being read", async () => {
  const { held } = memory(details(30));
  held.keepLeft("u1", 1, { url: "blob:reading", bytes: 10, width: 1, height: 1, picture: null });
  for (let n = 2; n <= 20; n += 1) { held.warm(`u${n}`); await settle(); }
  const ids = Array.from({ length: 30 }, (_, i) => `u${i + 1}`);
  expect(ids.filter((id) => held.page(id, 1) !== undefined)).toEqual(["u1", "u19", "u20"]);
  expect(MAX_PAGE_CHAPTERS).toBe(3);
  expect(ids.filter((id) => held.pages(id) !== null).length).toBeLessThanOrEqual(MAX_LISTS);
  expect(revoked).toHaveLength(17);                             // the bytes of the dropped ones are given back
});

it("stays inside its bytes, giving up the page that does not fit", async () => {
  const { held } = memory();
  held.keepLeft("u1", 1, { url: "blob:reading", bytes: MAX_BYTES - 1, width: 1, height: 1, picture: null });
  held.warm("u2");
  await settle();
  expect(held.page("u1", 1)).toBeDefined();
  expect(held.page("u2", 1)).toBeUndefined();
  expect(revoked).toHaveLength(1);
  // It is settled that this chapter waits: the pages of the one being read go on, and it is not fetched at every turn.
  expect(held.settled("u2")).toBe(true);
  const asked = calls.length;
  held.warm("u2");
  await settle();
  expect(calls).toHaveLength(asked);
});

it("is emptied when another Work is opened, and soon after its own is left", async () => {
  const { held, release } = memory();
  held.warm("u2");
  await settle();
  release();
  const again = held.hold("w");                                 // from the Work page into the reader
  await vi.advanceTimersByTimeAsync(10_000);
  expect(held.page("u2", 1)).toBeDefined();
  again();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(held.page("u2", 1)).toBeUndefined();
  expect(held.pages("u2")).toBeNull();
  expect(held.details("w", "t")).toBeNull();
  expect(revoked).toHaveLength(1);

  held.hold("w");
  held.warm("u2");
  await settle();
  held.hold("other");
  expect(held.page("u2", 1)).toBeUndefined();
});

it("does not take in what was still on its way when the Work was left", async () => {
  let open: (response: Response) => void = () => {};
  answers["/api/reader/units/u2/pages"] = () => new Promise((resolve) => { open = resolve; });
  const { held } = memory();
  void held.loadPages("u2");
  held.hold("other");
  open(json({ reading_unit_id: "u2", pages: [{ index: 1, label: null, url: null }] }));
  await settle();
  expect(held.pages("u2")).toBeNull();
  held.rememberDetails("w", "t", details());
  expect(held.details("w", "t")).toBeNull();
});

it("gives up what was asked for a chapter when it is left, but not what another chapter still needs", async () => {
  const signals: Record<string, AbortSignal | null | undefined> = {};
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    signals[String(input)] = init?.signal;
    return new Promise((_, reject) => { init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); });
  });
  const { held } = memory();
  const first = held.loadPages("u1").catch((error: Error) => error.name);
  held.warm("u2");
  held.leave("u1");
  held.read("u2");
  expect(await first).toBe("AbortError");
  const second = held.loadPages("u2");
  expect(held.loadPages("u2")).toBe(second);
  expect(signals["/api/reader/units/u2/pages"]!.aborted).toBe(false);
  held.hold("other");
  await expect(second).rejects.toThrow("aborted");
});
