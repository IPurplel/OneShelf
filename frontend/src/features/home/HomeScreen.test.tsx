/** Master §31, §32.3–32.5: home starts with the book you are in, holds what is real, and waits for no source. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FreshItem, HomeResponse, LibraryItem, Place } from "@/api/types";
import { get, mockApi, post } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { setViewport } from "@/test/viewport";
import { HomeScreen } from "./HomeScreen";

const EMPTY: HomeResponse = { hero: null, continue_reading: [], new_chapters: [], trending: [], latest: [], recently_added: [] };
const PLACE: Place = { unit_id: "u12", track_id: "t1", unit_type: "chapter", number: "12", title: "The storm", volume: null, page: 8, pages: 20 };
const item = (work_id: string, title: string, more: Partial<LibraryItem> = {}): LibraryItem => ({ work_id, title, cover_url: null, fraction: null, ...more });
const fresh = (work_id: string, title: string, daysAgo: number, count = 1): FreshItem =>
  ({ work_id, title, cover_url: null, content_type: "manga", count, newest_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString() });
const streak = (current: number) => get("/api/goals", { books: {}, streak: { current, longest: current, read_today: true, last_7: [] } });
const home = (payload: Partial<HomeResponse>, ...more: Parameters<typeof mockApi>[0]) => mockApi([get("/api/home", { ...EMPTY, ...payload }), ...more]);

beforeEach(() => vi.useFakeTimers({ now: new Date(2027, 0, 1, 20, 0), toFake: ["Date"] }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the book you are in", () => {
  it("says the chapter and the page, and its button opens that very chapter", async () => {
    home({ continue_reading: [item("w1", "The Irregular Chronicle", { fraction: 0.42, place: PLACE }), item("w2", "Dune", { fraction: 0.5, place: { ...PLACE, number: "3.5", unit_id: "u3" } })] });
    renderWithProviders(<HomeScreen />);
    const shelf = await screen.findByRole("region", { name: "Reading now" });
    const [first, second] = within(shelf).getAllByRole("listitem");
    expect(within(first!).getByText("Chapter 12, page 8 of 20")).toBeInTheDocument();
    expect(within(first!).getByRole("link", { name: /^Continue/ })).toHaveAttribute("href", "/read/u12?work=w1&track=t1");
    expect(within(second!).getByRole("link", { name: "Dune" })).toHaveAttribute("href", "/works/w2");
    expect(within(second!).getByText("Chapter 3.5")).toBeInTheDocument();     // no page: the card is small
  });

  it.each([
    ["a book in pages", { unit_type: "one_shot", number: null, title: "Complete book", page: 88, pages: 240 }, "Page 88 of 240"],
    ["a page of an unknown number", { page: 8, pages: null }, "Chapter 12, page 8"],
    ["the next chapter, not opened yet", { page: null, pages: null }, "Chapter 12"],
    ["a prologue", { unit_type: "prologue", number: "0", title: "Before the rain", page: 2, pages: 9 }, "\u2068Before the rain\u2069, page 2 of 9"],
    ["a number that is not one", { number: "12b", page: null, pages: null }, "Chapter \u206812b\u2069"],
  ] as const)("says it for %s", async (_name, place, words) => {
    home({ continue_reading: [item("w1", "Dune", { fraction: 0.3, place: { ...PLACE, ...place } })] });
    renderWithProviders(<HomeScreen />);
    await screen.findByRole("region", { name: "Reading now" });
    expect(document.querySelector(".worklead__line")).toHaveTextContent(words, { normalizeWhitespace: false });
  });

  it("says how much was read only where nothing exact is known", async () => {
    home({ continue_reading: [item("w1", "Dune", { fraction: 0.42, place: { ...PLACE, unit_type: "one_shot", number: null, page: null, pages: null } })] });
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByText("42% read")).toBeInTheDocument();
  });

  it("has a shelf to itself on a phone, with the others on the next one", async () => {
    setViewport("mobile");
    home({ continue_reading: [item("w1", "One", { place: PLACE }), item("w2", "Two", { place: PLACE })] });
    renderWithProviders(<HomeScreen />);
    const shelves = [await screen.findByRole("region", { name: "Where you left off" }), screen.getByRole("region", { name: "Reading now" })];
    expect(shelves.map((shelf) => within(shelf).getAllByRole("listitem").length)).toEqual([1, 1]);
    expect(within(shelves[1]!).getByRole("link", { name: "Two" })).toBeInTheDocument();
  });

  it.each(["en", "ar"] as const)("stands a plain book with the title where its cover fails in %s", async (language) => {
    home({ hero: { reason: "pinned", title: "حكاية القمر", work_id: "w1", cover_url: "/api/covers/missing" } });
    renderWithProviders(<HomeScreen />, { language });
    const first = (await screen.findByRole("heading", { level: 3, name: "حكاية القمر" })).closest("article")!;
    await waitFor(() => expect(first.querySelector("img")).not.toBeNull());
    fireEvent.error(first.querySelector("img")!);
    expect(first.querySelector("img")).toBeNull();
    expect(first.querySelector(".cover-placeholder")).toHaveAttribute("data-title", "حكاية القمر");
  });
});

describe("the greeting", () => {
  it.each([[7, "Good morning"], [13, "Good afternoon"], [20, "Good evening"], [2, "Good evening"]])("at %i o'clock is %s", async (hour, words) => {
    vi.setSystemTime(new Date(2027, 0, 1, hour, 0));
    home({});
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(words);
  });

  it("has the days read in a row beside it, and nothing when there are none or they cannot be known", async () => {
    const reading = { continue_reading: [item("w1", "Dune", { place: PLACE })] };
    home(reading, streak(4));
    const { unmount } = renderWithProviders(<HomeScreen />);
    expect(await screen.findByText("4 days of reading in a row")).toBeInTheDocument();
    unmount();
    for (const answer of [streak(0), get("/api/goals", {}, 500)]) {
      const calls = home(reading, answer);
      const shown = renderWithProviders(<HomeScreen />);
      await screen.findByRole("region", { name: "Reading now" });
      await waitFor(() => expect(calls.some((call) => call.url.startsWith("/api/goals"))).toBe(true));
      expect(document.querySelector(".home__streak")).toBeNull();
      shown.unmount();
    }
  });
});

describe("new chapters", () => {
  it("come second, each with how many and since when", async () => {
    home({ continue_reading: [item("w1", "Dune", { place: PLACE })], new_chapters: [fresh("w2", "Kingdom", 0, 3), fresh("w3", "Berserk", 1)],
           recently_added: [item("w4", "The Manual")] });
    renderWithProviders(<HomeScreen />);
    const row = await screen.findByRole("region", { name: "New chapters for you" });
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-labelledby") && within(region).getByRole("heading", { level: 2 }).textContent))
      .toEqual(["Reading now", "New chapters for you", "Recently added"]);
    const [kingdom, berserk] = within(row).getAllByRole("listitem");
    expect(within(kingdom!).getByText("3 new")).toBeInTheDocument();
    expect(within(kingdom!).getByText("Today")).toBeInTheDocument();
    expect(within(berserk!).getByText("Yesterday")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: /^All of/ })).toHaveAttribute("href", "/shelf?view=new");
  });

  it("can be marked as seen, and then leave", async () => {
    const calls = home({ new_chapters: [fresh("w2", "Kingdom", 0)] }, post("/api/follows/w2/seen", { marked: 1 }));
    renderWithProviders(<HomeScreen />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More for Kingdom" }));
    await user.click(await screen.findByRole("menuitem", { name: "Mark as seen" }));
    await waitFor(() => expect(calls.filter((call) => call.url.startsWith("/api/home"))).toHaveLength(2));
    expect(calls.some((call) => call.method === "POST" && call.url === "/api/follows/w2/seen")).toBe(true);
  });
});

describe("what is not there", () => {
  it("asks no source while there is anything in the library, and shows no empty shelf", async () => {
    const calls = home({ recently_added: [item("w2", "The Manual")] });
    renderWithProviders(<HomeScreen />);
    const added = await screen.findByRole("region", { name: "Recently added" });
    expect(within(added).getByRole("link", { name: "The Manual" })).toBeInTheDocument();
    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(calls.filter((call) => call.url.startsWith("/api/home")).map((call) => call.url)).toEqual(["/api/home?feeds=false"]);
  });

  it("invites a new account with one field and three works of the sources", async () => {
    const offered = ["A", "B", "C", "D"].map((title) => ({ work_id: `w${title}`, title, content_type: "manga", soft: false, availability: { en: 1 }, provenance: [], cover_url: title === "D" ? "/api/covers?d" : null }));
    home({ trending: offered });
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("heading", { name: "What would you like to read?" })).toBeInTheDocument();
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    const works = await screen.findByRole("list", { name: "Or start with one of these" });
    expect(within(works).getAllByRole("link").map((link) => link.textContent)).toEqual(["D", "A", "B"]);   // one with a cover first
    expect(screen.queryByText(/\d+ (works|books|readers)/i)).not.toBeInTheDocument();
  });

  it("offers a new account only the field when no source has anything to show", async () => {
    home({});
    renderWithProviders(<HomeScreen />);
    await screen.findByRole("heading", { name: "What would you like to read?" });
    await waitFor(() => expect(screen.queryByText("Or start with one of these")).not.toBeInTheDocument());
  });

  it("says so plainly when the library cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not responding|could not/i);
  });
});
