/** Master §26.1–26.24, §27: the Sequential Reader. Local reading needs no source, plugin or network. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkDetails } from "@/api/types";
import { ReaderScreen } from "./ReaderScreen";
import { renderWithProviders } from "@/test/render";
import { TestProviders } from "@/test/providers";
import { get, mockApi, post } from "@/test/http";
import { setViewport } from "@/test/viewport";

const PAGES = {
  reading_unit_id: "u2",
  pages: [
    { index: 1, label: "1", url: null },
    { index: 2, label: "2", url: null },
    { index: 3, label: "3", url: null },
  ],
};

const LONG = {
  reading_unit_id: "u2",
  pages: Array.from({ length: 60 }, (_, i) => ({ index: i + 1, label: String(i + 1), url: null })),
};

const READER_SETTINGS = {
  auto_mark_read_threshold: 0.97, smart_controls_hide_after_ms: 3000, remember_per_work: true,
  preload_next: 15, preload_previous: 4,
};

const WORK = {
  work: { id: "w1", title: "The Irregular Chronicle", original_title: null, creator: null, description: null,
          content_type: "manhwa", content_type_source: "source", aliases: [] },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [{ id: "t1", source_id: "local", language: "en", kind: "local", availability: "available", unit_count: 3 }],
  selected_track_id: "t1",
  units: [
    { id: "u1", title: "Prologue", number: null, unit_type: "prologue", volume: null, order: 1, release_date: null,
      availability: "available", url: null, downloaded: true, formats: ["cbz"], read_state: "read", fraction: 1,
      read_at: null, integrity: "ok", is_new: false },
    { id: "u2", title: "Chapter 1", number: "1", unit_type: "chapter", volume: null, order: 2, release_date: null,
      availability: "available", url: null, downloaded: true, formats: ["cbz"], read_state: "unread", fraction: 0,
      read_at: null, integrity: "ok", is_new: false },
    { id: "u3", title: "Special", number: null, unit_type: "special", volume: null, order: 3, release_date: null,
      availability: "available", url: null, downloaded: true, formats: ["cbz"], read_state: "unread", fraction: 0,
      read_at: null, integrity: "ok", is_new: true },
  ],
  continue_unit_id: "u2",
};

const PROGRESS = { read_state: "unread", fraction: 0, locator: null, revision: 0 };

function stub(extra: ReturnType<typeof get>[] = [], progress: Record<string, unknown> = PROGRESS) {
  return mockApi([
    ...extra,
    get("/api/reader/units/u2/pages", PAGES),
    get("/api/reader/units/u2/progress", progress),
    get("/api/works/w1", WORK),
    get("/api/reader/settings", READER_SETTINGS),
    post("/api/reader/units/u2/progress", { ...PROGRESS, revision: 1, read_state: "partial" }),
    post("/api/reader/units/u2/mark-read", { ...PROGRESS, revision: 1, read_state: "read" }),
  ]);
}

let restoreScroll: (() => void) | null = null;

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  restoreScroll?.();
  restoreScroll = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Sequential Reader", () => {
  it.each(["en", "ar"] as const)("shows an empty-unit recovery state in %s", async (language) => {
    const calls = mockApi([
      get("/api/reader/units/u2/pages", { reading_unit_id: "u2", pages: [] }),
      get("/api/reader/units/u2/progress", PROGRESS),
      get("/api/works/w1", WORK),
      get("/api/reader/settings", READER_SETTINGS),
    ]);
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" trackId="t1" />, { language });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(language === "en" ? /no pages/i : /صفحات/);
    expect(screen.getByRole("link", { name: language === "en" ? "Back to its page" : "العودة إلى صفحة التفاصيل" }))
      .toHaveAttribute("href", "/works/w1?track=t1");
    expect(screen.queryByText(/1\s*\/\s*0/)).toBeNull();
    expect(calls.some((call) => /\/pages\/\d+/.test(call.url))).toBe(false);
  });

  it("reports a failed Repair without hiding independent page Retry, then clears the error on success", async () => {
    stub();
    const original = globalThis.fetch;
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/downloads") {
        attempts += 1;
        return Promise.resolve(attempts === 1
          ? Response.json({ error: { message: "Repair unavailable" } }, { status: 503 })
          : Response.json({ batch_id: "b2" }));
      }
      return original(input, init);
    }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    fireEvent.error((await screen.findAllByRole("img", { name: /page \d/i }))[0]!);
    const failure = screen.getByRole("group", { name: /could not be loaded/i });
    await user.click(within(failure).getByRole("button", { name: /repair from the source/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/repair/i);
    expect(within(failure).getByRole("button", { name: /try again/i })).toBeEnabled();
    await user.click(within(failure).getByRole("button", { name: /repair from the source/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(attempts).toBe(2);
  });
  it("reads local pages without asking any source", async () => {
    const calls = stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);

    const pages = await screen.findAllByRole("img", { name: /page \d/i });
    expect(pages).toHaveLength(3);
    expect(pages[0]).toHaveAttribute("src", "/api/reader/units/u2/pages/1");
    expect(calls.every((call) => call.url.startsWith("/api/reader") || call.url.startsWith("/api/works"))).toBe(true);
  });

  it("offers the three sequential modes and remembers the choice for this work", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    const panel = screen.getByRole("dialog", { name: /reading settings/i });
    const modes = within(panel).getByRole("radiogroup", { name: /^pages$/i });
    expect(within(modes).getAllByRole("radio").map((r) => r.getAttribute("value")))
      .toEqual(["single", "double", "long_strip"]);

    await user.click(within(modes).getByRole("radio", { name: /two pages/i }));
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-mode", "double");
  });

  it("can show a page's colours inverted, for white text on black", async () => {
    // A book page with no background of its own (Noor Book's SVG pages) showed black text on the black
    // reader: nothing was readable. Pages now sit on paper, and a reader who wants a dark page can invert it.
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-page-colors", "original");

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i })).getByRole("switch", { name: /white text on black/i }));
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-page-colors", "inverted");
  });

  it("turns on a warm night light, and continuing to the next chapter, only when asked", async () => {
    // Night reading and a smoother way on (asked for 2026-11-10): both are the reader's choice, never automatic.
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-night", "off");
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    const panel = screen.getByRole("dialog", { name: /reading settings/i });
    const night = within(panel).getByRole("switch", { name: /night light/i });
    const autoNext = within(panel).getByRole("switch", { name: /go on to the next chapter/i });
    expect(night).not.toBeChecked();
    expect(autoNext).not.toBeChecked();
    await user.click(night);
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-night", "on");
  });

  it("requests visible single pages eagerly with high browser priority", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    const [first, second] = await screen.findAllByRole("img", { name: /page \d/i });
    // In Long Strip the page the chapter opens on goes first; the others wait to be scrolled near.
    expect(first).toHaveAttribute("loading", "eager");
    expect(second).toHaveAttribute("loading", "lazy");

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    expect(screen.getByRole("img", { name: /page 1/i })).toHaveAttribute("loading", "eager");
    expect(screen.getByRole("img", { name: /page 1/i })).toHaveAttribute("fetchpriority", "high");
  });

  it("respects reading direction rather than assuming left to right", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    const panel = screen.getByRole("dialog", { name: /reading settings/i });
    await user.click(within(panel).getByRole("radio", { name: /one page/i }));
    await user.click(within(panel).getByRole("radio", { name: /right to left/i }));
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-direction", "rtl");
  });

  it("keeps controls visible while a panel is open, and hides them when idle", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^chapters$/i }));
    act(() => { vi.advanceTimersByTime(6000); });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toBeVisible();   // a panel is open

    await user.keyboard("{Escape}");
    act(() => { window.dispatchEvent(new MouseEvent("pointermove", { clientY: 400 })); });   // the mouse leaves the button it pressed
    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toHaveAttribute("data-hidden", "true");
  });

  it("writes progress once the reader settles, carrying the revision it last saw", async () => {
    const calls = stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.keyboard("{ArrowRight}");
    act(() => { vi.advanceTimersByTime(1500); });

    const write = calls.find((call) => call.method === "POST" && call.url.endsWith("/progress"));
    expect(write).toBeDefined();
    expect((write!.body as { revision: number }).revision).toBe(0);
  });

  it("flushes progress when the tab is hidden", async () => {
    const calls = stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.keyboard("{ArrowRight}");

    act(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/progress"))).toBe(true);
  });

  it("ends the unit with the next unit in source order, never chapter plus one", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    const card = await screen.findByRole("region", { name: /end of/i });
    expect(within(card).getByRole("link", { name: /special/i })).toHaveAttribute("href", "/read/u3?work=w1");
    expect(within(card).getByRole("link", { name: /back to/i })).toHaveAttribute("href", "/works/w1");
  });

  it("shows the reading units and their states in the contents drawer", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /^chapters$/i }));
    const drawer = screen.getByRole("dialog", { name: /^chapters$/i });
    const items = await within(drawer).findAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining("Prologue"), expect.stringContaining("Chapter 1"), expect.stringContaining("Special"),
    ]);
    expect(within(drawer).getByRole("link", { current: true })).toHaveTextContent("Chapter 1");
  });

  it("pairs a double-page spread from the cover, and shifts the pairing when the book needs it", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    const panel = screen.getByRole("dialog", { name: /reading settings/i });
    await user.click(within(panel).getByRole("radio", { name: /two pages/i }));
    await user.keyboard("{Escape}");

    // The cover stands alone by default, so the spreads that follow line up (§26.8).
    expect(screen.getAllByRole("img", { name: /page \d/i })).toHaveLength(1);
    await user.keyboard("{ArrowRight}");
    expect(screen.getAllByRole("img", { name: /page \d/i }).map((img) => img.getAttribute("src")))
      .toEqual(["/api/reader/units/u2/pages/2", "/api/reader/units/u2/pages/3"]);

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("switch", { name: /first page alone/i }));
    await user.keyboard("{Escape}");
    await user.keyboard("{ArrowLeft}");
    expect(screen.getAllByRole("img", { name: /page \d/i }).map((img) => img.getAttribute("src")))
      .toEqual(["/api/reader/units/u2/pages/1", "/api/reader/units/u2/pages/2"]);

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("switch", { name: /shift the pairs/i }));
    await user.keyboard("{Escape}");
    expect(screen.getAllByRole("img", { name: /page \d/i })).toHaveLength(1);       // pairing moved by one
  });

  it("zooms from the keyboard and with Ctrl and the wheel, and resets to the fit", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const stage = screen.getByTestId("reader-stage");
    expect(stage).toHaveAttribute("data-zoom", "1");

    await user.keyboard("+");
    expect(Number(stage.getAttribute("data-zoom"))).toBeGreaterThan(1);
    await user.keyboard("0");
    expect(stage).toHaveAttribute("data-zoom", "1");

    fireEvent.wheel(stage, { deltaY: -120, ctrlKey: true });
    expect(Number(stage.getAttribute("data-zoom"))).toBeGreaterThan(1);

    fireEvent.wheel(stage, { deltaY: -120 });                       // a plain wheel is scrolling, not zooming
    const afterScroll = stage.getAttribute("data-zoom");
    fireEvent.wheel(stage, { deltaY: -120 });
    expect(stage).toHaveAttribute("data-zoom", afterScroll!);
  });

  it("zooms on a double tap and pans instead of turning the page while zoomed", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    // A horizontal swipe turns the page where that is what a swipe means: Long Strip scrolls instead.
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");
    const stage = screen.getByTestId("reader-stage");

    fireEvent.doubleClick(stage);
    expect(Number(stage.getAttribute("data-zoom"))).toBeGreaterThan(1);

    // A swipe while zoomed pans the page; it must not also turn it (§26.10).
    fireEvent.touchStart(stage, { touches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.touchMove(stage, { touches: [{ clientX: 60, clientY: 200 }] });
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 60, clientY: 200 }] });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");

    fireEvent.doubleClick(stage);
    expect(stage).toHaveAttribute("data-zoom", "1");
    fireEvent.touchStart(stage, { touches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.touchMove(stage, { touches: [{ clientX: 60, clientY: 200 }] });
    fireEvent.touchEnd(stage, { changedTouches: [{ clientX: 60, clientY: 200 }] });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("2 / 3");
  });

  it("goes fullscreen when asked, and says so", async () => {
    stub();
    const request = vi.fn(() => Promise.resolve());
    const exit = vi.fn(() => Promise.resolve());
    Object.defineProperty(Element.prototype, "requestFullscreen", { value: request, configurable: true });
    Object.defineProperty(document, "exitFullscreen", { value: exit, configurable: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /full screen/i }));
    expect(request).toHaveBeenCalled();

    Object.defineProperty(document, "fullscreenElement", { value: screen.getByTestId("reader-stage"),
                                                           configurable: true });
    act(() => { document.dispatchEvent(new Event("fullscreenchange")); });
    await user.keyboard("f");
    expect(exit).toHaveBeenCalled();
  });

  it("keeps the reading controls to three layers, with the rest behind More", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    const bar = screen.getByRole("toolbar", { name: /reading controls/i });
    expect(within(bar).queryByRole("button", { name: /mark as read/i })).not.toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /zoom in/i })).not.toBeInTheDocument();

    const more = within(bar).getByRole("button", { name: /more/i });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: /mark as read/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /zoom in/i })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menuitem", { name: /mark as read/i })).not.toBeInTheDocument();
  });

  it("fits a page to the reading area rather than leaving it at its own pixel size", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-fit", "smart");
  });

  it("carries the revision the library already holds, so the first write is not stale", async () => {
    const calls = mockApi([
      get("/api/reader/units/u2/pages", PAGES),
      get("/api/reader/units/u2/progress", { ...PROGRESS, revision: 3, fraction: 0.4, read_state: "partial" }),
      get("/api/works/w1", WORK),
    get("/api/reader/settings", READER_SETTINGS),
      post("/api/reader/units/u2/progress", { ...PROGRESS, revision: 4, read_state: "partial" }),
    ]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.keyboard("{ArrowRight}");
    act(() => { vi.advanceTimersByTime(1500); });

    const write = calls.find((call) => call.method === "POST" && call.url.endsWith("/progress"));
    expect((write!.body as { revision: number }).revision).toBe(3);
  });

  it("lets the keyboard reach the pages themselves, which scroll", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    const stage = screen.getByTestId("reader-stage");
    expect(stage).toHaveAttribute("tabindex", "0");
    expect(stage).toHaveAccessibleName();
  });

  it("opens a unit where it was left rather than at the beginning", async () => {
    stub([], { ...PROGRESS, read_state: "partial", fraction: 0.66, locator: { page: 2 }, revision: 4 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("2 / 3"));
  });

  it("brings the stored page into view in Long Strip, where every page is on screen", async () => {
    const scrollIntoView = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true });
    restoreScroll = () => {
      if (previous) Object.defineProperty(Element.prototype, "scrollIntoView", previous);
      else delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
    };
    stub([], { ...PROGRESS, read_state: "partial", fraction: 0.66, locator: { page: 3 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    const scrolled = scrollIntoView.mock.instances[0] as HTMLElement;
    expect(scrolled.querySelector("img")?.getAttribute("src")).toBe("/api/reader/units/u2/pages/3");
  });

  it("clamps a stored position that is past the end of the unit", async () => {
    stub([], { ...PROGRESS, read_state: "partial", fraction: 1, locator: { page: 99 }, revision: 1 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("3 / 3"));
  });

  it("starts at the beginning when the library holds no position", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");
  });

  it("writes nothing merely by resuming, so a newer tab is never overwritten", async () => {
    const calls = stub([], { ...PROGRESS, read_state: "partial", fraction: 0.66, locator: { page: 2 },
                             revision: 4 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("2 / 3"));

    act(() => { vi.advanceTimersByTime(4000); });
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/progress"))).toBe(false);
  });

  // §26.6, §26.18, §56: Long Strip keeps a bounded window around the reader, so a long chapter is never
  // held whole, and the window is the preload band the Master names.
  function longStub(progress: Record<string, unknown> = PROGRESS) {
    return mockApi([
      get("/api/reader/units/u2/pages", LONG),
      get("/api/reader/units/u2/progress", progress),
      get("/api/reader/settings", READER_SETTINGS),
      get("/api/works/w1", WORK),
      post("/api/reader/units/u2/progress", { ...PROGRESS, revision: 1, read_state: "partial" }),
    ]);
  }

  /** jsdom has no layout, so the stage is told how tall it is and where it is scrolled. */
  function scrollStage(stage: HTMLElement, top: number, pageHeight = 1000, count = 60) {
    Object.defineProperty(stage, "scrollHeight", { value: pageHeight * count, configurable: true });
    Object.defineProperty(stage, "clientHeight", { value: pageHeight, configurable: true });
    stage.scrollTop = top;
    fireEvent.scroll(stage);
  }

  it("keeps the resumed page anchored when loaded images shrink the estimated strip height", async () => {
    longStub({ ...PROGRESS, locator: { page: 30 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findByRole("img", { name: "Page 30" });
    const stage = screen.getByTestId("reader-stage");
    stage.scrollTop = 34800; // 29 pages at the initial 1200px estimate
    Object.defineProperty(stage, "getBoundingClientRect", { value: () => ({ top: 0 }) });
    Object.defineProperty(stage, "scrollTo", { value: ({ top }: ScrollToOptions) => { stage.scrollTop = top ?? 0; } });
    for (const frame of stage.querySelectorAll<HTMLElement>("[data-page-slot]")) {
      Object.defineProperty(frame, "getBoundingClientRect", { value: () => {
        const height = Number.parseFloat(frame.style.minBlockSize);
        const top = Number(frame.dataset.pageSlot) * height - stage.scrollTop;
        return { top, bottom: top + height, height };
      } });
    }
    const image = screen.getByRole("img", { name: "Page 30" });
    Object.defineProperty(image, "getBoundingClientRect", { value: () => ({ height: 500 }) });
    fireEvent.load(image);
    expect(image.parentElement!.getBoundingClientRect().top).toBe(0);
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("30 / 60");
  });

  it("holds only a bounded window of a long chapter, not the whole of it", async () => {
    longStub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() => {
      const mounted = screen.getAllByRole("img", { name: /page \d/i });
      expect(mounted.length).toBeLessThanOrEqual(20);          // previous 4 + current + next 15
      expect(mounted.length).toBeGreaterThan(1);
    });
    expect(screen.getAllByRole("img", { name: /page \d/i }).length).toBeLessThan(60);
  });

  it("moves the window as the reader scrolls, and keeps the scroll height steady", async () => {
    longStub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const stage = screen.getByTestId("reader-stage");

    const mounted = () => screen.getAllByRole("img", { name: /page \d/i })
      .map((img) => Number(img.closest<HTMLElement>("[data-page]")!.dataset.page));
    expect(mounted()).toContain(1);

    act(() => { scrollStage(stage, 20_000); });                // about page 21 of 60

    await waitFor(() => expect(mounted()).toContain(21));
    expect(mounted()).not.toContain(1);                        // the far page was released
    expect(mounted().length).toBeLessThanOrEqual(20);

    // The spacers stand in for what is not mounted, so the strip keeps its full height.
    const total = [...stage.querySelectorAll<HTMLElement>("[data-spacer]")]
      .reduce((sum, node) => sum + Number(node.dataset.pages), 0)
      + screen.getAllByRole("img", { name: /page \d/i }).length;
    expect(total).toBe(60);
  });

  it("preloads the next fifteen and the previous four, and no further", async () => {
    longStub({ ...PROGRESS, read_state: "partial", fraction: 0.5, locator: { page: 30 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() => {
      const shown = screen.getAllByRole("img", { name: /page \d/i })
        .map((img) => Number(img.closest<HTMLElement>("[data-page]")!.dataset.page));
      expect(Math.min(...shown)).toBe(26);                     // 30 − 4
      expect(Math.max(...shown)).toBe(45);                     // 30 + 15
    });
  });

  it("resumes inside the window, so virtualization does not lose the position", async () => {
    longStub({ ...PROGRESS, read_state: "partial", fraction: 0.75, locator: { page: 45 }, revision: 3 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("45 / 60"));
    const shown = screen.getAllByRole("img", { name: /page \d/i })
      .map((img) => img.getAttribute("src"));
    expect(shown).toContain("/api/reader/units/u2/pages/45");
  });

  it("writes progress as the reader scrolls, with the revision it last saw", async () => {
    const calls = longStub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    act(() => { scrollStage(screen.getByTestId("reader-stage"), 10_000); });
    act(() => { vi.advanceTimersByTime(1500); });

    const write = calls.find((call) => call.method === "POST" && call.url.endsWith("/progress"));
    expect(write).toBeDefined();
    expect((write!.body as { locator: { page: number } }).locator.page).toBeGreaterThan(1);
    expect((write!.body as { revision: number }).revision).toBe(0);
    void user;
  });

  it("prefetches the band around a single page without putting it on screen", async () => {
    const calls = longStub({ ...PROGRESS, read_state: "partial", fraction: 0.5, locator: { page: 30 }, revision: 2 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");

    // One page is on screen; §26.18's band is fetched quietly around it.
    await waitFor(() => expect(screen.getAllByRole("img", { name: /page \d/i })).toHaveLength(1));
    fireEvent.load(screen.getByRole("img", { name: /page 30/i }));
    const asked = () => calls.filter((call) => call.url.includes("/u2/") && call.url.includes("?prefetch=1"));
    await waitFor(() => expect(asked()).toHaveLength(1));
    // The page about to be turned to goes first; the rest waits for the next chapter's first page, or for
    // the news that it cannot be had, as here.
    expect(asked()[0]!.url).toBe("/api/reader/units/u2/pages/31?prefetch=1");
    act(() => { vi.advanceTimersByTime(5000); });
    await waitFor(() => expect(asked()).toHaveLength(19));
    const prefetched = asked()
      .map((call) => Number(call.url.split("/").pop()!.split("?")[0]))
      .sort((a, b) => a - b);

    expect(Math.min(...prefetched)).toBe(26);                  // 30 − 4
    expect(Math.max(...prefetched)).toBe(45);                  // 30 + 15
    expect(prefetched).not.toContain(30);                      // the page itself is already on screen
    expect(screen.getAllByRole("img", { name: /page \d/i })).toHaveLength(1);
  });

  it("has the server read ahead of the page on screen, in Long Strip too, once that page is here", async () => {
    const calls = longStub({ ...PROGRESS, read_state: "partial", fraction: 0.5, locator: { page: 30 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    const asked = () => calls.filter((call) => call.url === "/api/reader/units/u2/read-ahead");
    const page = await screen.findByRole("img", { name: /page 30/i });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(asked()).toHaveLength(0);                           // nothing competes with the page being waited for

    fireEvent.load(page);
    act(() => { vi.advanceTimersByTime(300); });
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]!.body).toEqual({ page: 31, next_pages: 2 });
  });

  it("shows the work it was handed instead of asking for it again", async () => {
    const calls = stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" trackId="t1" details={WORK as unknown as WorkDetails} />);
    await screen.findAllByRole("img", { name: /page \d/i });
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(calls.some((call) => call.url.startsWith("/api/works/"))).toBe(false);
  });

  it("waits for the first visible page before starting background preloads", async () => {
    const calls = stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");
    await act(async () => {});
    expect(calls.some((call) => call.url.includes("?prefetch=1"))).toBe(false);

    fireEvent.load(screen.getByRole("img", { name: /page 1/i }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/reader/units/u2/pages/2?prefetch=1"))
      .toBe(true));
  });

  it("does not fan out preloads when the first visible page fails", async () => {
    const calls = stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");
    fireEvent.error(screen.getByRole("img", { name: /page 1/i }));
    await act(async () => {});
    expect(calls.some((call) => call.url.includes("?prefetch=1"))).toBe(false);
  });

  it("reuses a completed preload on page turn and releases it on leaving the reader", async () => {
    const create = vi.fn(() => "blob:reader-page-2");
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    });
    const calls = stub([get("/api/reader/units/u2/pages/2", { image: "synthetic" })]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");

    fireEvent.load(screen.getByRole("img", { name: /page 1/i }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("img", { name: /page 2/i })).toHaveAttribute("src", "blob:reader-page-2");
    expect(calls.filter((call) => call.url.includes("/pages/2"))).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /long strip/i }));
    expect(revoke).not.toHaveBeenCalled();

    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:reader-page-2");
  });

  it("cancels a queued preload and requests it as a visible page on turn", async () => {
    const create = vi.fn(() => "blob:in-flight-page-2");
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    });
    const calls = stub();
    const original = globalThis.fetch;
    let pendingSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/reader/units/u2/pages/2?prefetch=1") {
        calls.push({ url: String(input), method: "GET", body: undefined });
        pendingSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          pendingSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        });
      }
      return original(input, init);
    }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");
    fireEvent.load(screen.getByRole("img", { name: /page 1/i }));
    await waitFor(() => expect(pendingSignal).toBeDefined());

    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(pendingSignal?.aborted).toBe(true));
    expect(screen.getByRole("img", { name: /page 2/i }))
      .toHaveAttribute("src", "/api/reader/units/u2/pages/2");
    expect(create).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.url.includes("/pages/2"))).toHaveLength(1);
  });

  it("treats a revisited page without a retained blob as a new foreground load", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i }))
      .getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");
    fireEvent.load(screen.getByRole("img", { name: /page 1/i }));

    await user.keyboard("{ArrowRight}");
    fireEvent.load(screen.getByRole("img", { name: /page 2/i }));
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("img", { name: /page 1/i }).closest("[data-loaded]"))
      .toHaveAttribute("data-loaded", "false");
  });

  it("reads its position from the pages themselves, not from an estimated height", async () => {
    // A chapter's pages are not all the same height. If the window were driven by an average, the reader
    // would be told they are somewhere they are not — and, after resuming, the window could shift away
    // from the page they asked for. The mounted pages' own positions are the truth (§26.6).
    longStub({ ...PROGRESS, read_state: "partial", fraction: 0.5, locator: { page: 30 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const stage = screen.getByTestId("reader-stage");
    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("30 / 60"));

    // The stage sits at y=0; page 33 is the one crossing the top of it.
    Object.defineProperty(stage, "getBoundingClientRect", {
      value: () => ({ top: 0, bottom: 900, height: 900 }), configurable: true });
    for (const img of stage.querySelectorAll<HTMLElement>("[data-page-slot]")) {
      const slot = Number(img.dataset.pageSlot);
      const top = (slot - 32) * 900;                      // slot 32 (page 33) starts at the top
      Object.defineProperty(img, "getBoundingClientRect", {
        value: () => ({ top, bottom: top + 900, height: 900 }), configurable: true });
    }

    act(() => { fireEvent.scroll(stage); });

    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("33 / 60"));
  });

  it("reserves each page's space before it loads, so the strip does not shift under the reader", async () => {
    // An <img> with nothing loaded is zero pixels tall. Without reserved space, pages loading *above* the
    // viewport push the strip down and the reader silently drifts backwards — which is what happened on
    // re-entry: the library said page 30, the reader ended up on 23 (I-11).
    longStub({ ...PROGRESS, read_state: "partial", fraction: 0.25, locator: { page: 30 }, revision: 2 });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("30 / 60"));

    for (const page of screen.getAllByRole("img", { name: /page \d/i })) {
      const frame = page.closest<HTMLElement>("[data-page]");
      expect(frame!.style.minBlockSize || frame!.style.minHeight).not.toBe("");
    }
    const spacer = screen.getByTestId("reader-stage").querySelector<HTMLElement>('[data-spacer="before"]');
    expect(spacer!.style.blockSize).toBe(`${25 * 1200}px`);      // the same estimate, used consistently
  });

  // §26.19, §26.21, §26.14, §26.12, §26.11, §26.2: what the reader needs at hand.
  it("says whether this unit is on the device, and can fetch the whole work", async () => {
    const calls = stub([get("/api/works/w1", { ...WORK, units: WORK.units.map((unit) => ({ ...unit, downloaded: unit.id === "u2" })) }),
                        post("/api/downloads", { batch_id: "b1", state: "active", pending: 2 })]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    const bar = screen.getByRole("toolbar", { name: /reading controls/i });
    await user.click(within(bar).getByRole("button", { name: /more/i }));
    expect(screen.getByRole("menuitem", { name: /^downloaded/i })).toBeDisabled();
    await user.click(screen.getByRole("menuitem", { name: /download every chapter/i }));

    const enqueue = calls.find((call) => call.method === "POST" && call.url === "/api/downloads");
    expect((enqueue?.body as { unit_ids: string[] }).unit_ids).toEqual(["u1", "u3"]);       // not what is here already
  });

  it("marks a unit unread as readily as read", async () => {
    const calls = stub([get("/api/works/w1", { ...WORK, units: WORK.units.map((unit) => ({ ...unit, read_state: "read" })) }), post("/api/reader/units/u2/mark-unread", { ...PROGRESS, read_state: "unread" })]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /more/i }));
    await user.click(screen.getByRole("menuitem", { name: /mark as unread/i }));
    expect(calls.some((call) => call.url === "/api/reader/units/u2/mark-unread")).toBe(true);
  });

  it("offers Retry, Repair from Source and Skip when a page will not load", async () => {
    const calls = stub([post("/api/downloads", { batch_id: "b2", state: "active", pending: 1 })]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    const pages = await screen.findAllByRole("img", { name: /page \d/i });

    fireEvent.error(pages[1]!);
    const failure = await screen.findByRole("group", { name: /could not be loaded/i });
    expect(within(failure).getByRole("button", { name: /try again/i })).toBeInTheDocument();
    expect(within(failure).getByRole("button", { name: /skip this page/i })).toBeInTheDocument();

    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(screen.getByRole("img", { name: /page 2/i })).toHaveAttribute("src", "/api/reader/units/u2/pages/2?retry=1");
    fireEvent.error(screen.getByRole("img", { name: /page 2/i }));

    await user.click(within(screen.getByRole("group", { name: /could not be loaded/i }))
      .getByRole("button", { name: /repair from the source/i }));
    const repair = calls.find((call) => call.method === "POST" && call.url === "/api/downloads");
    expect(repair?.body).toEqual({ unit_ids: ["u2"], repair: true });
  });

  it("retries a failed pages request and then renders the returned pages", async () => {
    stub();
    const original = globalThis.fetch;
    let fail = true;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/reader/units/u2/pages" && fail) {
        return Promise.resolve(Response.json({ error: { message: "Pages unavailable" } }, { status: 503 }));
      }
      return original(input, init);
    }));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Pages unavailable");
    fail = false;
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findAllByRole("img", { name: /page \d/i })).toHaveLength(3);
  });

  it("moves through the unit with a scrubber that respects reading direction", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    const scrubber = screen.getByRole("slider", { name: /page/i });
    expect(scrubber).toHaveAttribute("aria-valuemin", "1");
    expect(scrubber).toHaveAttribute("aria-valuemax", "3");

    fireEvent.change(scrubber, { target: { value: "3" } });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("3 / 3");

    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    const panel = within(screen.getByRole("dialog", { name: /reading settings/i }));
    await user.click(panel.getByRole("radio", { name: /one page/i }));
    await user.click(panel.getByRole("radio", { name: /right to left/i }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("slider", { name: /page/i })).toHaveAttribute("dir", "rtl");
  });

  it("starts the next unit clean, rather than carrying the last one's failures into it", async () => {
    // The route keeps one reader mounted across units, so page-level state has to belong to the unit it
    // came from: a page that failed in chapter 1 was still shown as failed in chapter 2, and the
    // end-of-unit card arrived with it (I-20).
    mockApi([
      get("/api/reader/units/u2/pages", PAGES),
      get("/api/reader/units/u2/progress", PROGRESS),
      get("/api/reader/units/u3/pages", { ...PAGES, reading_unit_id: "u3" }),
      get("/api/reader/units/u3/progress", PROGRESS),
      get("/api/works/w1", WORK),
      get("/api/reader/settings", READER_SETTINGS),
    ]);
    const view = renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    const pages = await screen.findAllByRole("img", { name: /page \d/i });

    fireEvent.error(pages[1]!);
    expect(await screen.findByRole("group", { name: /could not be loaded/i })).toBeInTheDocument();

    // Same providers, same mounted reader — only the unit changes, exactly as the route does.
    view.rerender(<TestProviders><ReaderScreen unitId="u3" workId="w1" /></TestProviders>);
    await waitFor(() => expect(screen.queryByRole("group", { name: /could not be loaded/i })).toBeNull());
    expect((await screen.findAllByRole("img", { name: /page \d/i }))).toHaveLength(3);
    // And it opens at its own beginning, not at the page the last unit was left on.
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");
  });

  it("downloads this unit from the keyboard, like every other reading action", async () => {
    // §26.5 names download in the reader's keyboard set; every other key in that list worked.
    const calls = stub([get("/api/works/w1", { ...WORK, units: WORK.units.map((unit) => ({ ...unit, downloaded: false, integrity: "none" })) }),
                        post("/api/downloads", { batch_id: "b1", state: "active", pending: 1 })]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.keyboard("d");
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/downloads"))
      .toBe(true));
    expect(calls.find((call) => call.url === "/api/downloads")?.body).toEqual({ unit_ids: ["u2"] });
  });

  it("keeps Smart fit steady across pages instead of deciding per page", async () => {
    // §26.9: Smart that re-decides for each page makes the strip jump as pages load. One decision for
    // the whole unit is what makes it stable, so the fit must not change as the reader moves.
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    const stage = screen.getByTestId("reader-stage");
    expect(stage).toHaveAttribute("data-fit", "smart");
    for (const page of screen.getAllByRole("img", { name: /page \d/i })) {
      fireEvent.load(page);                      // pages arrive at whatever size they happen to be
      expect(stage).toHaveAttribute("data-fit", "smart");
    }

    await user.keyboard("{ArrowRight}");
    expect(stage).toHaveAttribute("data-fit", "smart");
    // One decision for every page, not one each: every page is styled by the same single class.
    const classes = new Set(screen.getAllByRole("img", { name: /page \d/i }).map((p) => p.className));
    expect([...classes]).toEqual(["reader__page"]);
  });

  it("filters the contents by what is new, as well as unread and downloaded", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });

    await user.click(screen.getByRole("button", { name: /^chapters$/i }));
    const drawer = screen.getByRole("dialog", { name: /^chapters$/i });
    expect((await within(drawer).findAllByRole("listitem")).length).toBe(3);

    await user.click(within(drawer).getByRole("button", { name: /^new$/i }));
    const shown = within(drawer).getAllByRole("listitem");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toHaveTextContent("Special");          // the one unit Follow recorded as new
  });
});


it("does not offer or trigger permanent downloads for an online-only track", async () => {
  const calls=mockApi([
    get("/api/works/w1", { ...WORK, tracks: WORK.tracks.map(track => ({ ...track, can_download: false })) }),
    get("/api/reader/units/u2/pages", PAGES), get("/api/reader/units/u2/progress", PROGRESS),
    get("/api/reader/settings", READER_SETTINGS), post("/api/downloads", {}),
  ]);
  renderWithProviders(<ReaderScreen unitId="u2" workId="w1" trackId="t1" />);
  await screen.findByRole("toolbar", { name: /reading controls/i });
  fireEvent.keyDown(window, { key: "d" });
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(screen.queryByRole("menuitem", { name: /download (this|every)/i })).not.toBeInTheDocument();
  expect(calls.filter(call => call.url === "/api/downloads")).toEqual([]);
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.error((await screen.findAllByRole("img", { name: /page \d/i }))[0]!);
  const failure = screen.getByRole("group", { name: /could not be loaded/i });
  expect(within(failure).queryByRole("button", { name: /repair from the source/i })).not.toBeInTheDocument();
  expect(within(failure).getByRole("button", { name: /try again/i })).toBeEnabled();
});


it("waits for the selected track's capabilities before enabling the download shortcut", async () => {
  const calls=stub([post("/api/downloads", {})]);
  const fetch=globalThis.fetch;
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    String(input).startsWith("/api/works/w1") ? new Promise<Response>(resolve => { release=resolve; }) : fetch(input,init)));
  renderWithProviders(<ReaderScreen unitId="u2" workId="w1" trackId="t1" />);
  fireEvent.keyDown(window, { key: "d" });
  expect(calls.filter(call => call.url === "/api/downloads")).toEqual([]);
  await act(async () => release(Response.json({ ...WORK, tracks: WORK.tracks.map(track => ({ ...track, can_download: false })) })));
  fireEvent.keyDown(window, { key: "d" });
  expect(calls.filter(call => call.url === "/api/downloads")).toEqual([]);
});

describe("Reader chrome", () => {
  it.each(["en", "ar"] as const)("offers the chapters either side and a counter that reads 1 / 3 in %s", async (language) => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />, { language });
    await screen.findAllByRole("img", { name: /page \d|صفحة/i });
    const bottom = screen.getByRole("toolbar", { name: language === "en" ? /reading progress/i : /تقدّم القراءة/ });
    const links = within(bottom).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/read/u1?work=w1", "/read/u3?work=w1"]);
    expect(links[0]).toHaveAccessibleName(language === "en" ? "Previous chapter: Prologue" : "الفصل السابق: Prologue");
    expect(links[1]).toHaveAccessibleName(language === "en" ? "Next chapter: Special" : "الفصل التالي: Special");
    const counter = bottom.querySelector("bdi");
    expect(counter).toHaveAttribute("dir", "ltr");
    expect(counter).toHaveTextContent("1 / 3");
  });

  it("makes hidden bars unreachable, and brings them back when Tab looks for a control", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    act(() => { vi.advanceTimersByTime(4000); });
    const bar = screen.getByRole("toolbar", { name: /reading controls/i });
    expect(bar).toHaveAttribute("data-hidden", "true");
    expect(bar).toHaveAttribute("inert");
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveAttribute("inert");

    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).not.toHaveAttribute("inert");
    expect(screen.getByTestId("reader-stage")).toHaveAttribute("role", "region");
  });

  it("lets the mouse rest on the page, and brings the bars when it goes to an edge", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    act(() => { vi.advanceTimersByTime(4000); });
    const bar = screen.getByRole("toolbar", { name: /reading controls/i });
    fireEvent.mouseMove(screen.getByTestId("reader-stage"), { clientY: window.innerHeight / 2 });
    expect(bar).toHaveAttribute("inert");
    fireEvent.mouseMove(screen.getByTestId("reader-stage"), { clientY: window.innerHeight - 20 });
    expect(bar).not.toHaveAttribute("inert");
  });

  it("names the work in its own direction, so a long name loses its end and not its beginning", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />, { language: "ar" });
    expect(await screen.findByRole("heading", { level: 1 })).toHaveAttribute("dir", "auto");
  });

  it("jumps to the first and last page with Home and End", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const progress = () => screen.getByRole("toolbar", { name: /reading progress/i });

    fireEvent.keyDown(window, { key: "End" });
    expect(progress()).toHaveTextContent("3 / 3");
    fireEvent.keyDown(window, { key: "Home" });
    expect(progress()).toHaveTextContent("1 / 3");
  });

  it("leaves page keys to a control that is being used", async () => {
    stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    fireEvent.keyDown(screen.getByRole("slider", { name: /page/i }), { key: "End" });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");
  });

  it("keeps the phone's top bar to icons, with full screen and the unit's state behind More", async () => {
    setViewport("mobile");
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const bar = screen.getByRole("toolbar", { name: /reading controls/i });
    expect(within(bar).queryByRole("button", { name: /full screen/i })).toBeNull();
    for (const name of [/^back$/i, /^chapters$/i, /^more$/i]) {
      expect(within(bar).getByRole(name.source.includes("back") ? "link" : "button", { name })).toBeInTheDocument();
    }
    expect(within(screen.getByRole("toolbar", { name: /reading progress/i })).getByRole("button", { name: /reading settings/i })).toBeInTheDocument();
    await user.click(within(bar).getByRole("button", { name: /^more$/i }));
    expect(screen.getByRole("menuitem", { name: /full screen/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^downloaded/i })).toBeInTheDocument();
  });

  it("turns the page from the outer thirds and shows the bars from the middle, on a touch screen", async () => {
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    await user.click(screen.getByRole("button", { name: /reading settings/i }));
    await user.click(within(screen.getByRole("dialog", { name: /reading settings/i })).getByRole("radio", { name: /one page/i }));
    await user.keyboard("{Escape}");

    const stage = screen.getByTestId("reader-stage");
    Object.defineProperty(stage, "getBoundingClientRect", {
      value: () => ({ left: 0, top: 0, width: 300, height: 600, right: 300, bottom: 600 }) });
    const tap = (clientX: number) => {
      // jsdom has no PointerEvent, so the finger is described on a plain event.
      const down = new Event("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      fireEvent(stage, down);
      fireEvent.click(stage, { clientX, clientY: 300 });
    };
    tap(280);
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("2 / 3");
    tap(20);
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");

    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toHaveAttribute("data-hidden", "true");
    tap(150);
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toHaveAttribute("data-hidden", "false");

    // Two quick taps on a side are two pages; in the middle they zoom, and leave the bars as they were.
    tap(280); tap(280);
    fireEvent.doubleClick(stage, { clientX: 280, clientY: 300 });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("3 / 3");
    expect(stage).toHaveAttribute("data-zoom", "1");
    tap(150); tap(150);
    fireEvent.doubleClick(stage, { clientX: 150, clientY: 300 });
    expect(screen.getByRole("toolbar", { name: /reading controls/i })).toHaveAttribute("data-hidden", "false");
    expect(Number(stage.getAttribute("data-zoom"))).toBeGreaterThan(1);
  });

  it("tells a finger about the sides once there is a page to turn, and not over a message", async () => {
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    stub([get("/api/works/w1", { ...WORK, work: { ...WORK.work, content_type: "comic" } })]);
    const first = renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    const page = await screen.findByRole("img", { name: /page 1/i });
    expect(screen.queryByText(/tap the sides/i)).toBeNull();
    fireEvent.load(page);
    expect(await screen.findByText(/tap the sides/i)).toBeInTheDocument();
    // It waits for its reader, however slow: a touch anywhere, here on a bar, takes it away for good.
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(screen.getByText(/tap the sides/i)).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole("toolbar", { name: /reading progress/i, hidden: true }));
    expect(screen.queryByText(/tap the sides/i)).toBeNull();
    first.unmount();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    fireEvent.load(await screen.findByRole("img", { name: /page 1/i }));
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByText(/tap the sides/i)).toBeNull();
  });

  it("ends a unit as read, with the next unit named as the next step", async () => {
    const calls = stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(window, { key: "ArrowRight" });
    const card = await screen.findByRole("region", { name: /end of/i });
    const next = within(card).getByRole("link", { name: /next chapter.*special/i });
    expect(next).toHaveFocus();
    act(() => { vi.advanceTimersByTime(1500); });
    const writes = calls.filter((call) => call.method === "POST" && call.url.endsWith("/progress"));
    expect((writes.at(-1)!.body as { fraction: number }).fraction).toBe(1);
  });

  const kind = (content_type: string) => stub([get("/api/works/w1", { ...WORK, work: { ...WORK.work, content_type } })]);
  it.each([["manga", "single", "rtl"], ["comic", "single", "ltr"], ["manhwa", "long_strip", "ltr"]] as const)(
    "opens a %s the way it is made to be read", async (type, mode, direction) => {
      kind(type);
      renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
      await screen.findAllByRole("img", { name: /page \d/i });
      await waitFor(() => expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-mode", mode));
      expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-direction", direction);
    });

  it("lays the way on under the last page of a strip, and finishes the chapter when it is scrolled to", async () => {
    const calls = stub();
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const stage = screen.getByTestId("reader-stage");
    const next = screen.getByRole("link", { name: /next chapter.*chapter 2|^next chapter\s*special/i });
    expect(next).not.toHaveFocus();
    expect(stage).toHaveAttribute("data-end", "false");

    const at = (bottom: number) => {
      Object.defineProperty(next, "getBoundingClientRect", { value: () => ({ height: 60, bottom }), configurable: true });
      fireEvent.wheel(stage);
      fireEvent.scroll(stage);
    };
    Object.defineProperty(stage, "getBoundingClientRect", { value: () => ({ top: 0, bottom: 800, height: 800 }), configurable: true });
    at(1400);
    expect(stage).toHaveAttribute("data-end", "false");
    at(700);
    expect(stage).toHaveAttribute("data-end", "true");
    act(() => { vi.advanceTimersByTime(1500); });
    const writes = calls.filter((call) => call.method === "POST" && call.url.endsWith("/progress"));
    expect((writes.at(-1)!.body as { fraction: number }).fraction).toBe(1);
    at(1400);
    expect(stage).toHaveAttribute("data-end", "false");
  });

  it("goes back from the end of a chapter to its last page", async () => {
    kind("comic");
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await waitFor(() => expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-mode", "single"));
    fireEvent.keyDown(window, { key: "End" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("region", { name: /end of/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.queryByRole("region", { name: /end of/i })).toBeNull();
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("3 / 3");
  });

  it("scrolls down a strip with the arrow, and goes a page on in a comic", async () => {
    stub();
    const view = renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await screen.findAllByRole("img", { name: /page \d/i });
    const stage = screen.getByTestId("reader-stage");
    const scrollBy = vi.fn();
    Object.defineProperty(stage, "scrollBy", { value: scrollBy });
    Object.defineProperty(stage, "clientHeight", { value: 1000 });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: " " });
    expect(scrollBy.mock.calls).toEqual([[{ top: 200 }], [{ top: 850 }]]);
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("1 / 3");
    view.unmount();

    kind("comic");
    renderWithProviders(<ReaderScreen unitId="u2" workId="w1" />);
    await waitFor(() => expect(screen.getByTestId("reader-stage")).toHaveAttribute("data-mode", "single"));
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByRole("toolbar", { name: /reading progress/i })).toHaveTextContent("2 / 3");
  });
});
