/** Changing chapter inside the reader: what is asked, what is shown meanwhile, and what never may be (I-20). */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";
import { chapters } from "./chapterMemory";
import { saveSettings, DEFAULT_SETTINGS } from "./settings";

const UNITS = [1, 2, 3].map((n) => ({
  id: `u${n}`, title: `Chapter ${n}`, number: String(n), unit_type: "chapter", volume: null, order: n, release_date: null,
  availability: "available", url: null, downloaded: false, formats: [], read_state: "unread", fraction: 0, read_at: null,
  integrity: "none", is_new: false }));
const DETAILS = {
  work: { id: "w", title: "A Work", original_title: null, creator: null, description: null, content_type: "manhwa",
          content_type_source: "source", aliases: [] },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [{ id: "t", source_id: "s", source_name: "Source S", language: "en", kind: "source", availability: "available", listing_id: "l", unit_count: 3 }],
  selected_track_id: "t", continue_unit_id: "u1", units: UNITS };

let calls: { url: string; method: string; body: unknown; signal?: AbortSignal | null }[];
let answers: Record<string, () => Response | Promise<Response>>;
const progress = (page: number | null, revision = 0) =>
  Response.json({ read_state: "partial", fraction: 0.5, locator: page === null ? null : { page }, revision });
const asked = (part: string, from = 0) => calls.slice(from).filter((call) => call.url.includes(part));
const image = (n: number) => screen.findByRole("img", { name: `Page ${n}` });
const source = (n: number) => screen.queryByRole("img", { name: `Page ${n}` })?.getAttribute("src") ?? null;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  calls = [];
  answers = {};
  saveSettings("w", { ...DEFAULT_SETTINGS, mode: "single" });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) as unknown : null,
                 signal: init?.signal });
    const path = url.split("?")[0]!;
    const answer = answers[path];
    if (answer !== undefined) return answer();
    if (path.startsWith("/api/works/w")) return Response.json(DETAILS);
    if (path === "/api/reader/settings") return Response.json({ preload_next: 15, preload_previous: 4 });
    if (path.endsWith("/context")) return Response.json({ work_id: "w", track_id: "t", formats: [], kind: "images" });
    if (path.endsWith("/progress")) return progress(null);
    if (path.endsWith("/pages")) return Response.json({ reading_unit_id: "x", pages: Array.from({ length: 9 }, (_, i) => ({ index: i + 1, label: null, url: null })) });
    if (/\/pages\/\d+$/.test(path)) return new Response(new Blob([path]));
    return Response.json({}, { status: path.startsWith("/api/reader") ? 200 : 404 });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function openFirst() {
  const view = renderApp({ route: "/read/u1?work=w&track=t" });
  fireEvent.load(await image(1));
  await wait(500);
  return view;
}
const go = (name: RegExp) => fireEvent.click(screen.getByRole("link", { name }));

it("paints the next chapter's first page from this browser, and asks nothing about it before", async () => {
  await openFirst();
  expect(chapters.page("u2", 1)).toBeDefined();
  const before = calls.length;
  go(/chapter 2/i);
  // In the same step: no request, no wait, no placeholder in between.
  expect(source(1)).toMatch(/^blob:/);
  expect(document.querySelector(".reader__page--skeleton")).toBeNull();
  await wait(100);
  expect(asked("/context", before)).toEqual([]);
  expect(asked("/api/works/w", before).filter((call) => !call.url.includes("/leave"))).toEqual([]);
  expect(asked("/alternatives", 0)).toEqual([]);
  expect(asked("/api/reader/settings", before)).toEqual([]);
  expect(asked("/u2/pages", before).filter((call) => call.url === "/api/reader/units/u2/pages")).toEqual([]);
});

it("keeps the reader's own frame from chapter to chapter, and says which chapter it is now", async () => {
  await openFirst();
  const stage = screen.getByTestId("reader-stage");
  go(/chapter 2/i);
  await wait(50);
  expect(screen.getByTestId("reader-stage")).toBe(stage);
  expect(screen.getByText("Now reading: Chapter 2")).toBeInTheDocument();
});

it("shows the frame, the new title and a place for the page while a chapter has to wait, and never the old page", async () => {
  let open: (response: Response) => void = () => {};
  answers["/api/reader/units/u3/pages"] = () => new Promise((resolve) => { open = resolve; });
  answers["/api/reader/units/u2/pages/1"] = () => new Response(null, { status: 503, headers: { "Retry-After": "60" } });
  await openFirst();
  go(/chapter 2/i);
  fireEvent.load(await image(1));
  go(/chapter 3/i);
  expect(screen.queryByRole("img", { name: /page/i })).toBeNull();
  expect(screen.getByText("Opening", { exact: false }).closest('[role="status"]')).not.toBeNull();
  expect(document.querySelector(".reader__unit")).toHaveTextContent("Chapter 3");
  expect(screen.getByRole("link", { name: /back/i })).toBeInTheDocument();
  open(Response.json({ reading_unit_id: "u3", pages: [{ index: 1, label: null, url: null }] }));
  expect(await image(1)).toHaveAttribute("src", expect.stringContaining("/units/u3/pages/1"));
});

it("does not start a page over when a copy of it arrives while it is being loaded", async () => {
  let open: (response: Response) => void = () => {};
  answers["/api/reader/units/u2/pages/1"] = () => new Promise((resolve) => { open = resolve; });
  await openFirst();
  go(/chapter 2/i);
  expect(await image(1)).toHaveAttribute("src", "/api/reader/units/u2/pages/1");
  open(new Response(new Blob(["page"])));
  await waitFor(() => expect(chapters.page("u2", 1)).toBeDefined());
  await wait(50);
  expect(source(1)).toBe("/api/reader/units/u2/pages/1");
});

it("does not carry a finished chapter's end card, page or failure into the next", async () => {
  await openFirst();
  fireEvent.keyDown(window, { key: "End" });
  await image(9);
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(await screen.findByRole("region", { name: /end of chapter 1/i })).toBeInTheDocument();
  await wait(50);
  fireEvent.click(screen.getByRole("link", { name: /^next chapter$|^next chapter(?!:)/i }));
  expect(screen.queryByRole("region", { name: /end of chapter 1/i })).toBeNull();
  expect(screen.getByText("1 / 9")).toBeInTheDocument();
  await wait(50);
  // The card that had the focus is gone: the keyboard goes on in the pages, not at the top of the document.
  expect(document.activeElement).toBe(screen.getByTestId("reader-stage"));
});

it("goes back to where the previous chapter was left, at once and without asking for its page again", async () => {
  await openFirst();
  for (let n = 2; n <= 4; n += 1) {
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.load(await image(n));
    await wait(50);
  }
  answers["/api/reader/units/u1/progress"] = () => progress(4, 1);
  go(/chapter 2/i);
  await wait(200);
  const before = calls.length;
  go(/chapter 1/i);
  expect(source(4)).toMatch(/^blob:/);
  expect(screen.getByText("4 / 9")).toBeInTheDocument();
  await wait(200);
  expect(asked("/u1/pages/4", before)).toEqual([]);
});

it("follows a newer position from another device, unless the reader has already moved", async () => {
  await openFirst();
  go(/chapter 2/i);
  await wait(100);
  answers["/api/reader/units/u1/progress"] = () => progress(6, 7);
  go(/chapter 1/i);
  await waitFor(() => expect(screen.getByText("6 / 9")).toBeInTheDocument());

  let answer: (response: Response) => void = () => {};
  answers["/api/reader/units/u2/progress"] = () => new Promise((resolve) => { answer = resolve; });
  go(/chapter 2/i);
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(screen.getByText("2 / 9")).toBeInTheDocument();
  await act(async () => { answer(progress(8, 9)); });
  await wait(50);
  expect(screen.getByText("2 / 9")).toBeInTheDocument();
});

it("asks the library what the chapter is when it does not open as the ones before it", async () => {
  answers["/api/reader/units/u2/pages"] = () => Response.json({ error: { code: "PAGES_NOT_AVAILABLE", message: "No pages" } }, { status: 409 });
  answers["/api/reader/units/u2/pages/1"] = () => new Response(null, { status: 409 });
  await openFirst();
  answers["/api/reader/units/u2/context"] = () => Response.json({ work_id: "w", track_id: "t", formats: [], kind: "external", url: null });
  go(/chapter 2/i);
  expect(await screen.findByRole("heading", { name: /source|elsewhere|only/i })).toBeInTheDocument();
});

it("shows an old page list at once, and takes over what the source lists now", async () => {
  await openFirst();
  fireEvent.keyDown(window, { key: "End" });
  await image(9);
  answers["/api/reader/units/u1/progress"] = () => progress(9, 1);
  go(/chapter 2/i);
  await wait(100);
  await wait(6 * 60_000);
  answers["/api/reader/units/u1/pages"] = () => Response.json({ reading_unit_id: "u1", pages: [1, 2].map((index) => ({ index, label: null, url: null })) });
  go(/chapter 1/i);
  expect(screen.getByText("9 / 9")).toBeInTheDocument();
  expect(await screen.findByText("2 / 2")).toBeInTheDocument();
  expect(await image(2)).toBeInTheDocument();
});

it("asks the server to read ahead after a few turns, not at each", async () => {
  await openFirst();
  expect(asked("/read-ahead").map((call) => call.body)).toEqual([{ page: 2, next_pages: 2 }]);
  for (let n = 2; n <= 5; n += 1) {
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.load(await image(n));
    await wait(400);
  }
  expect(asked("/read-ahead").map((call) => call.body)).toEqual([{ page: 2, next_pages: 2 }, { page: 5, next_pages: 2 }]);
});

/** An answer that never comes, given up like a real request when its signal says so. */
const never = (path: string) => () => new Promise<Response>((_, reject) => {
  asked(path).at(-1)!.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
});

it("gives up the page request of a chapter that is left, which holds a place in front of the source", async () => {
  answers["/api/reader/units/u2/pages/1"] = never("/u2/pages/1");
  await openFirst();
  const loaded = await image(1);
  Object.defineProperty(loaded, "complete", { value: true });
  go(/chapter 2/i);
  const waiting = await image(1);
  expect(waiting).toHaveAttribute("src", "/api/reader/units/u2/pages/1");
  // The page that had arrived has nothing to give up.
  expect(loaded).toHaveAttribute("src");
  go(/chapter 3/i);
  expect(waiting).not.toBeInTheDocument();
  expect(waiting).not.toHaveAttribute("src");
  expect(asked("/u2/pages/1?prefetch=1").every((call) => call.signal?.aborted)).toBe(true);
});

it("gives up the page list of a chapter that is left, so pressing next quickly waits for the last one only", async () => {
  answers["/api/reader/units/u2/pages"] = never("/u2/pages");
  answers["/api/reader/units/u2/pages/1"] = never("/u2/pages/1");
  await openFirst();
  go(/chapter 2/i);
  await wait(20);
  const list = asked("/u2/pages").filter((call) => call.url === "/api/reader/units/u2/pages");
  expect(list).toHaveLength(1);
  expect(list[0]!.signal?.aborted).toBe(false);
  go(/chapter 3/i);
  expect(list[0]!.signal?.aborted).toBe(true);
  expect(await image(1)).toHaveAttribute("src", expect.stringContaining("/units/u3/pages/1"));
  expect(screen.queryByRole("alert")).toBeNull();
  // Going back asks again: a list that was given up is not taken for one that failed.
  delete answers["/api/reader/units/u2/pages"];
  go(/chapter 2/i);
  expect(await image(1)).toHaveAttribute("src", expect.stringContaining("/units/u2/pages/1"));
});

it("lets the far pages of a long strip wait until the next chapter's first page is here", async () => {
  let open: (response: Response) => void = () => {};
  answers["/api/reader/units/u2/pages/1"] = () => new Promise((resolve) => { open = resolve; });
  saveSettings("w", { ...DEFAULT_SETTINGS, mode: "long_strip" });
  await openFirst();
  const address = (n: number) => document.querySelector(`[data-page="${n}"] img`)?.getAttribute("src") ?? null;
  expect(address(2)).toBe("/api/reader/units/u1/pages/2");
  expect(address(3)).toBeNull();
  fireEvent.load(await image(2));
  await wait(50);
  expect(asked("/u2/pages/1?prefetch=1")).toHaveLength(1);
  expect(address(3)).toBeNull();
  open(new Response(new Blob(["page"])));
  await waitFor(() => expect(address(3)).toBe("/api/reader/units/u1/pages/3"));
  expect(address(2)).toBe("/api/reader/units/u1/pages/2");
});

it("gives the page under a failed one its address: that one is only a small box", async () => {
  answers["/api/reader/units/u2/pages/1"] = never("/u2/pages/1");
  saveSettings("w", { ...DEFAULT_SETTINGS, mode: "long_strip" });
  await openFirst();
  const address = (n: number) => document.querySelector(`[data-page="${n}"] img`)?.getAttribute("src") ?? null;
  expect(address(3)).toBeNull();
  vi.useFakeTimers();
  try {
    for (let i = 0; i < 6 && address(2) !== null; i += 1) {
      fireEvent.error(document.querySelector('[data-page="2"] img')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    }
  } finally { vi.useRealTimers(); }
  await waitFor(() => expect(address(3)).toBe("/api/reader/units/u1/pages/3"));
});

it("asks for nothing of the next chapter while the page on screen is still on its way", async () => {
  answers["/api/reader/units/u2/pages/1"] = never("/u2/pages/1");
  await openFirst();
  go(/chapter 2/i);
  await image(1);
  await wait(8000);
  expect(asked("/units/u3/pages")).toEqual([]);
  fireEvent.load(await image(1));
  await wait(6000);
  expect(asked("/units/u3/pages/1?prefetch=1")).toHaveLength(1);
});
