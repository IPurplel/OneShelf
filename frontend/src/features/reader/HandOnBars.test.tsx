/** The bars go away by themselves, but never from under a hand that is at them or on its way (§26.3). */
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { connection } from "@/api/connection";
import { renderWithProviders } from "@/test/render";
import { get, mockApi, post } from "@/test/http";
import { ReaderScreen } from "./ReaderScreen";

const unit = (id: string, number: string) => ({ id, title: `Chapter ${number}`, number, unit_type: "chapter", volume: null, order: Number(number),
  release_date: null, availability: "available", url: null, downloaded: true, formats: ["cbz"], read_state: "unread", fraction: 0, read_at: null, integrity: "ok" });
const WORK = {
  work: { id: "w", title: "The Lamp", original_title: null, creator: null, description: null, content_type: "manga", content_type_source: "source", aliases: [] },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [{ id: "t", source_id: "mangadex", language: "en", kind: "source", listing_id: "l", availability: "available", unit_count: 2 }],
  selected_track_id: "t", units: [unit("u1", "1"), unit("u2", "2")], continue_unit_id: "u1",
};
const PROGRESS = { read_state: "unread", fraction: 0, locator: null, revision: 0 };
const PAGES = Array.from({ length: 3 }, (_, index) => ({ index: index + 1, label: String(index + 1), url: null }));
const read = () => mockApi([
  get("/api/reader/units/u1/pages", { reading_unit_id: "u1", pages: PAGES }), get("/api/reader/units/u1/progress", PROGRESS),
  get("/api/works/w", WORK), post("/api/reader/units/u1/progress", { ...PROGRESS, revision: 1 }), get("/api/health", { status: "ok" }),
]);

const bars = () => screen.getByRole("toolbar", { name: /reading controls/i, hidden: true });
/** jsdom lays nothing out: the page is as wide as the window. */
const stage = () => {
  const element = screen.getByTestId("reader-stage");
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }) as DOMRect;
  return element;
};
/** jsdom has no PointerEvent that says where it was. */
const hand = (type: string, clientY: number, pointerType: string) =>
  act(() => { window.dispatchEvent(Object.assign(new MouseEvent(type, { clientY }), { pointerType })); });
const passes = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const hidden = () => bars().getAttribute("data-hidden") === "true";
async function open() {
  read();
  renderWithProviders(<ReaderScreen unitId="u1" workId="w" trackId="t" />);
  await screen.findAllByRole("img", { name: /page 1/i });
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => { act(() => connection.answered()); vi.useRealTimers(); vi.unstubAllGlobals(); window.localStorage.clear(); });

it("keeps the bars while the mouse rests near them, and lets them go once it is back on the page", async () => {
  await open();
  hand("pointermove", window.innerHeight - 90, "mouse");
  passes(10_000);
  expect(hidden()).toBe(false);
  hand("pointermove", 400, "mouse");
  passes(2800);
  expect(hidden()).toBe(false);
  passes(3000);
  expect(hidden()).toBe(true);
});

it("keeps the bars while a finger lies near them, and begins their time again when it is lifted", async () => {
  await open();
  passes(2500);
  hand("pointerdown", 30, "touch");
  passes(10_000);
  expect(hidden()).toBe(false);
  hand("pointerup", 30, "touch");
  passes(2800);
  expect(hidden()).toBe(false);
  passes(3000);
  expect(hidden()).toBe(true);
});

it("begins the time of the bars after the last touch, wherever that was", async () => {
  await open();
  passes(2800);
  hand("pointerdown", 400, "touch");
  hand("pointerup", 400, "touch");
  passes(2800);
  expect(hidden()).toBe(false);
  passes(300);
  expect(hidden()).toBe(true);
});

it("takes a tap where a bar just was for the bar, and turns no page with it", async () => {
  await open();
  passes(3100);
  expect(hidden()).toBe(true);
  fireEvent.click(stage(), { clientX: 5, clientY: window.innerHeight - 20 });
  expect(hidden()).toBe(false);
  expect(screen.getByText("1 / 3")).toBeInTheDocument();
});

it("turns the page with the same tap once the bars have been gone for a while", async () => {
  await open();
  passes(5000);
  fireEvent.click(stage(), { clientX: 5, clientY: window.innerHeight - 20 });
  expect(hidden()).toBe(true);
  expect(screen.getByText("2 / 3")).toBeInTheDocument();
});

it("says that there is no connection when a page fails without one, and loads it once OneShelf answers", async () => {
  await open();
  const answering = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
  const [page] = screen.getAllByRole("img", { name: /page 1/i });
  await act(async () => { fireEvent.error(page!); });
  const failure = await screen.findByRole("group", { name: /no connection to oneshelf/i });
  expect(failure).toHaveTextContent(/loads by itself/i);
  expect(failure).not.toHaveTextContent(/source/i);

  vi.stubGlobal("fetch", answering);
  await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
  expect(screen.queryByRole("group", { name: /no connection/i })).toBeNull();
  expect(screen.getByRole("img", { name: /page 1/i })).toHaveAttribute("src", "/api/reader/units/u1/pages/1?retry=1");
});

it("still blames the page alone when OneShelf itself answers", async () => {
  await open();
  await act(async () => { fireEvent.error(screen.getAllByRole("img", { name: /page 1/i })[0]!); });
  const failure = screen.getByRole("group", { name: /page could not be loaded/i });
  expect(failure).toHaveTextContent(/repair from the source/i);
});
