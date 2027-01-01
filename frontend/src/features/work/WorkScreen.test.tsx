/** Master §32.8, §4, §22, §47: Work Details shows one Work, its tracks, and an index of units. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLocation, useNavigate } from "react-router-dom";

import { WorkScreen } from "./WorkScreen";
import { renderLive, renderWithProviders } from "@/test/render";
import { del, get, mockApi, post } from "@/test/http";

const DETAILS = {
  work: {
    id: "w1", title: "The Irregular Chronicle", original_title: null, creator: "A. Writer",
    description: "A quiet story.", content_type: "manga", content_type_source: "source", aliases: [],
  },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [
    { id: "t-en", source_id: "local", language: "en", kind: "local", availability: "available", unit_count: 2 },
    { id: "t-ar", source_id: "mangadex", language: "ar", kind: "source", availability: "available", unit_count: 5 },
  ],
  selected_track_id: "t-en",
  units: [
    { id: "u1", title: "Prologue", number: null, unit_type: "prologue", volume: null, order: 1,
      release_date: null, availability: "available", url: null, downloaded: true, formats: ["cbz"],
      read_state: "read", fraction: 1, read_at: "2026-09-18T10:00:00+00:00" },
    { id: "u2", title: "Chapter 3.5", number: "3.5", unit_type: "special", volume: null, order: 2,
      release_date: "2026-09-01", availability: "available", url: null, downloaded: false, formats: [],
      read_state: "partial", fraction: 0.5, read_at: "2026-09-18T11:00:00+00:00" },
  ],
  continue_unit_id: "u2",
};

afterEach(() => vi.unstubAllGlobals());

describe("Getting ready to read", () => {
  afterEach(() => vi.useRealTimers());

  async function staying(details: unknown) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mockApi([get("/api/works/w1", details)]);
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { name: "The Irregular Chronicle" });
    const asked = () => calls.filter((call) => call.url.endsWith("/read-ahead"));
    expect(asked()).toHaveLength(0);                      // passing through asks a source for nothing
    await act(async () => {});                             // the page has settled, and only then does time pass
    act(() => { vi.advanceTimersByTime(1000); });
    return asked();
  }

  it("has the page reading would open on fetched, and only that page", async () => {
    const asked = await staying({ ...DETAILS, selected_track_id: "t-ar" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ method: "POST", url: "/api/reader/units/u2/read-ahead", body: { limit: 1 } });
  });

  it("asks for nothing when the chapter is already on this device", async () => {
    const units = DETAILS.units.map((unit) => ({ ...unit, downloaded: true }));
    expect(await staying({ ...DETAILS, selected_track_id: "t-ar", units })).toHaveLength(0);
  });
});

describe("Getting a chapter ready in the browser", () => {
  afterEach(() => vi.useRealTimers());

  function open(details: unknown) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mockApi([get("/api/works/w1", details)]);
    renderWithProviders(<WorkScreen workId="w1" />);
    return () => calls.filter((call) => call.url.startsWith("/api/reader/units/")).map((call) => call.url);
  }

  it("warms the chapter reading would open on once someone stays, and a row they press at once", async () => {
    const units = DETAILS.units.map((unit) => ({ ...unit, downloaded: true, formats: ["cbz"] }));
    const asked = open({ ...DETAILS, units });
    const row = await screen.findByRole("link", { name: /prologue/i });
    await act(async () => {});
    expect(asked()).toEqual([]);
    fireEvent.pointerDown(row, { pointerType: "mouse" });
    await waitFor(() => expect(asked()).toContain("/api/reader/units/u1/context"));
    act(() => { vi.advanceTimersByTime(1000); });
    await waitFor(() => expect(asked()).toContain("/api/reader/units/u2/context"));
  });

  it("warms nothing for a source that only lists its works", async () => {
    const tracks = DETAILS.tracks.map((track) => ({ ...track, kind: "source", delivers: false }));
    const units = DETAILS.units.map((unit) => ({ ...unit, downloaded: false, formats: [] }));
    const asked = open({ ...DETAILS, tracks, units });
    fireEvent.pointerDown(await screen.findByRole("link", { name: /prologue/i }), { pointerType: "mouse" });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(asked()).toEqual([]);
  });
});

describe("Deleting downloads", () => {
  it("deletes one chapter's file after saying what stays, and reloads the list", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS),
                           del("/api/units/u1/files", { unit_id: "u1", deleted_files: 1, freed_bytes: 2048 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: "Delete the download of Prologue" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/reading progress/i);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);   // nothing goes before the answer
    await user.click(within(dialog).getByRole("button", { name: "Delete files" }));

    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/units/u1/files"))
      .toBe(true));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/works/w1").length).toBeGreaterThan(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers to delete every download of the work, with its size", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS),
      get("/api/shelf/w1/removal-summary", { work_id: "w1", files: 3, bytes: 3 * 1024 * 1024,
                                             has_progress: true, is_followed: false }),
      del("/api/works/w1/files", { work_id: "w1", deleted_files: 3, freed_bytes: 3 * 1024 * 1024 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /^delete downloads$/i }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/3 files \(⁨?3\.0 MB⁩?\)/);
    await user.click(within(dialog).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/works/w1/files"))
      .toBe(true));
  });
});

describe("Work Details", () => {
  it("distinguishes same-source editions and marks detached saved tracks", async () => {
    const tracks = [
      { id: "first", source_id: "gutenberg", language: "en", kind: "source", availability: "available",
        listing_title: "Frankenstein", listing_key: "edition-1818", unit_count: 2 },
      { id: "second", source_id: "gutenberg", language: "en", kind: "source", availability: "available",
        listing_title: "Frankenstein", listing_key: "edition-1831", unit_count: 3 },
      { id: "archived", source_id: "gutenberg", language: "en", kind: "source", availability: "unavailable",
        listing_id: null, listing_title: "Frankenstein", listing_key: "edition-1797", unit_count: 1 },
    ];
    mockApi([get("/api/works/w1", { ...DETAILS, tracks, selected_track_id: "archived" })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("tab", { name: /sources/i }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText(/Frankenstein.*edition-1818/i)).toBeInTheDocument();
    expect(within(panel).getByText(/Frankenstein.*edition-1831/i)).toBeInTheDocument();
    expect(within(panel).getByText(/Frankenstein.*edition-1797/i)).toBeInTheDocument();
    expect(within(panel).getByText(/Archived source/i)).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /refresh chapter list/i })).toBeNull();
  });

  it("lets an empty source track open an available translation without replacing its saved track", async () => {
    const empty = { ...DETAILS, tracks: [{ id: "t-ja", source_id: "oneshelf.mangadex", language: "ja",
      kind: "source", availability: "available", unit_count: 0 }],
      selected_track_id: "t-ja", units: [], continue_unit_id: null };
    const translated = { ...DETAILS, tracks: [...empty.tracks, { id: "t-new", source_id: "oneshelf.mangadex",
      language: "en", kind: "source", availability: "available", unit_count: 2 }],
      selected_track_id: "t-new" };
    const calls = mockApi([
      { match: url => url === "/api/works/w1?track_id=t-new", payload: translated },
      get("/api/works/w1", empty),
      post("/api/tracks/t-ja/catalog/refresh", { track_id: "t-ja", state: "trusted", unit_count: 0,
        reason: null }),
      get("/api/tracks/t-ja/languages", { source_id: "oneshelf.mangadex", listing_key: "manga-1",
        title: "The Irregular Chronicle", content_type: "manga", languages: ["en", "fr"] }),
      post("/api/listings/open", { work_id: "w1", track_id: "t-new", catalog: "refreshed" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ja" });
    await user.click(await screen.findByRole("tab", { name: /sources/i }));
    await user.click(screen.getByRole("button", { name: /find reading languages/i }));
    await user.click(await screen.findByRole("button", { name: /english/i }));
    expect(calls).toContainEqual({ url: "/api/listings/open", method: "POST", body: {
      source_id: "oneshelf.mangadex", listing_key: "manga-1", title: "The Irregular Chronicle",
      content_type: "manga", language: "en",
    } });
    await user.click(await screen.findByRole("tab", { name: /read/i }));
    expect(await screen.findByRole("link", { name: /chapter 3.5/i })).toBeInTheDocument();
  });

  it("explains when a reported translation has no chapters readable in OneShelf", async () => {
    const empty = { ...DETAILS, tracks: [{ id: "t-ja", source_id: "oneshelf.mangadex", language: "ja",
      kind: "source", availability: "available", unit_count: 0 }],
      selected_track_id: "t-ja", units: [], continue_unit_id: null };
    mockApi([
      get("/api/works/w1", empty),
      get("/api/tracks/t-ja/languages", { source_id: "oneshelf.mangadex", listing_key: "manga-1",
        title: "The Irregular Chronicle", content_type: "manga", languages: ["en"] }),
      post("/api/tracks/t-ja/catalog/refresh", { track_id: "t-ja", state: "trusted", unit_count: 0, reason: null }),
      post("/api/listings/open", { work_id: "w1", track_id: "t-en", catalog: "empty" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ja" });
    await user.click(await screen.findByRole("tab", { name: /sources/i }));
    await user.click(screen.getByRole("button", { name: /find reading languages/i }));
    await user.click(await screen.findByRole("button", { name: /english/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/no readable chapters/i);
    expect(screen.getByText("Current source")).toBeInTheDocument();
  });

  it("queues all available chapters that are not already downloaded in one action", async () => {
    const details = { ...DETAILS, selected_track_id: "t-ar", units: [...DETAILS.units,
      { ...DETAILS.units[1], id: "u3", title: "Chapter 4", availability: "unknown" },
      { ...DETAILS.units[1], id: "u4", title: "Unavailable", availability: "unavailable" },
    ] };
    const calls = mockApi([get("/api/works/w1", details), post("/api/downloads", { batch_id: "b1", pending: 1, skipped: 1 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    // Beside the title with the other actions, so a whole series or book is one tap from the top (2026-11-09).
    const header = (await screen.findByRole("heading", { level: 1 })).closest(".work__intro") as HTMLElement;
    await user.click(within(header).getByRole("button", { name: /^download all$/i }));
    expect(calls.find(call => call.url === "/api/downloads" && call.method === "POST")?.body)
      .toEqual({ unit_ids: ["u2", "u3"] });
    expect(await screen.findByRole("status")).toHaveTextContent(/2 chapters requested/i);
  });

  it("keeps the bulk request state when switching tabs", async () => {
    const details = { ...DETAILS, selected_track_id: "t-ar" };
    const calls = mockApi([get("/api/works/w1", details), post("/api/downloads", { batch_id: "b1", pending: 1 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /^download all$/i }));
    expect(await screen.findByText(/1 chapter requested/i)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /details/i }));
    await user.click(screen.getByRole("tab", { name: /read/i }));
    expect(screen.getByText(/1 chapter requested/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^download all$/i })).toBeNull();
    expect(calls.filter(call => call.url === "/api/downloads" && call.method === "POST")).toHaveLength(1);
  });

  it("does not offer a bulk download for a local track", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("list", { name: /^chapters$/i });
    expect(screen.queryByRole("button", { name: /^download all$/i })).not.toBeInTheDocument();
  });

  it.each(["en", "ar"] as const)("moves horizontal tab focus and selection by keyboard in %s", async (language) => {
    mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { language });
    const tabs = within(await screen.findByRole("tablist")).getAllByRole("tab");
    tabs[0]!.focus();
    // The arrow goes where it points: the second tab is to the left when the page is written from the right.
    const [on, back] = language === "ar" ? ["{ArrowLeft}", "{ArrowRight}"] : ["{ArrowRight}", "{ArrowLeft}"];
    await user.keyboard(on);
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(tabs[0]).toHaveFocus();
    await user.keyboard(back);
    expect(tabs[2]).toHaveFocus();
    await user.keyboard("{End}");
    expect(tabs[2]).toHaveAttribute("tabindex", "0");
    expect(tabs[0]).toHaveAttribute("tabindex", "-1");
  });
  it("cannot follow the old track while the selected track is loading", async () => {
    let answerArabic!: (response: Response) => void;
    const arabic = new Promise<Response>((resolve) => { answerArabic = resolve; });
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/api/works/w1?track_id=t-ar") return arabic;
      if (url.startsWith("/api/works/w1")) return Promise.resolve(Response.json(DETAILS));
      return Promise.resolve(Response.json({ work_id: "w1" }));
    }));
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-en" });
    await screen.findByRole("button", { name: /^follow$/i });
    await user.click(screen.getByRole("tab", { name: /sources/i }));
    await user.click(screen.getByRole("button", { name: /mangadex/i }));
    expect(screen.queryByRole("button", { name: /^follow$/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /^continue$/i })).toBeNull();
    expect(calls.filter(call => call.url === "/api/follows/w1")).toHaveLength(0);
    answerArabic(Response.json({ ...DETAILS, selected_track_id: "t-ar" }));
    await user.click(await screen.findByRole("button", { name: /^follow$/i }));
    expect(calls.find(call => call.url === "/api/follows/w1")?.body)
      .toEqual({ language: "ar", source_id: "mangadex", track_id: "t-ar" });
  });

  it("ignores a late B response after switching A to B to A", async () => {
    let answerB!: (response: Response) => void;
    let answerA!: (response: Response) => void;
    const b = new Promise<Response>(resolve => { answerB = resolve; });
    const a = new Promise<Response>(resolve => { answerA = resolve; });
    let aRequests = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("track_id=t-ar")) return b;
      if (url.endsWith("track_id=t-en")) return ++aRequests === 1 ? Promise.resolve(Response.json(DETAILS)) : a;
      return Promise.resolve(Response.json({}));
    }));
    function Navigate() {
      const navigate = useNavigate();
      return <><button onClick={() => navigate("/works/w1?track=t-ar")}>Arabic track</button>
        <button onClick={() => navigate("/works/w1?track=t-en")}>English track</button></>;
    }
    const user = userEvent.setup();
    renderWithProviders(<><WorkScreen workId="w1" /><Navigate /></>, { route: "/works/w1?track=t-en" });
    await screen.findByRole("button", { name: /^follow$/i });
    await user.click(screen.getByRole("button", { name: "Arabic track" }));
    await user.click(screen.getByRole("button", { name: "English track" }));
    answerB(Response.json({ ...DETAILS, selected_track_id: "t-ar" }));
    expect(screen.queryByRole("button", { name: /^follow$/i })).toBeNull();
    answerA(Response.json(DETAILS));
    await waitFor(() => expect(screen.getByRole("link", { name: /^continue$/i }))
      .toHaveAttribute("href", "/read/u2?work=w1&track=t-en"));
  });

  it("does not present actions when the response names a different track", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/this source's chapters could not be loaded/i);
    expect(screen.queryByRole("button", { name: /^follow$/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /^continue$/i })).toBeNull();
  });

  it.each(["en", "ar"] as const)("shows a stable selected marker while Favorite and Pin toggle in %s", async (language) => {
    const shelf = { ...DETAILS.shelf };
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/works/w1") return Promise.resolve(Response.json({ ...DETAILS, shelf }));
      if (String(input) === "/api/shelf/w1" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        calls.push(body);
        Object.assign(shelf, body);
        return Promise.resolve(Response.json({ work_id: "w1" }));
      }
      return Promise.resolve(Response.json({}));
    }));
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { language });
    const labels = language === "en" ? ["Favorite", "Pin"] : ["مفضّلة", "تثبيت"];
    for (const label of labels) {
      const button = await screen.findByRole("button", { name: label });
      const mark = button.querySelector(".work__toggleMark");
      expect(mark).toHaveAttribute("aria-hidden", "true");
      expect(button).toHaveAttribute("aria-pressed", "false");
      await user.click(button);
      await waitFor(() => expect(button).toHaveAttribute("aria-pressed", "true"));
      expect(button.querySelector(".work__toggleMark")).toBe(mark);
      await user.click(button);
      await waitFor(() => expect(button).toHaveAttribute("aria-pressed", "false"));
      expect(button.querySelector(".work__toggleMark")).toBe(mark);
    }
    expect(calls).toEqual([{ favorite: true }, { favorite: false }, { pinned: true }, { pinned: false }]);
  });

  it.each(["en", "ar"] as const)("keeps Continue before the complete long description in %s", async (language) => {
    const description = "A long story description. ".repeat(100);
    mockApi([get("/api/works/w1", { ...DETAILS, work: { ...DETAILS.work,
      title: "A very long title that can wrap several times on a narrow screen",
      creator: "A very long creator name across several editions", description } })]);
    renderWithProviders(<WorkScreen workId="w1" />, { language });
    const link = await screen.findByRole("link", { name: language === "en" ? "Continue" : "متابعة" });
    const paragraph = screen.getByText(description.trim());
    expect(link.compareDocumentPosition(paragraph) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(paragraph).toHaveTextContent(description.trim());
  });

  it("localizes its metadata labels in Arabic", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { language: "ar" });
    await user.click(await screen.findByRole("tab", { name: /التفاصيل/i }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText("المؤلف")).toBeInTheDocument();
    expect(within(panel).getByText("النوع")).toBeInTheDocument();
    expect(within(panel).queryByText("Creator")).toBeNull();
  });
  it("keeps a chosen track in the URL through history navigation", async () => {
    const calls = mockApi([
      { match: url => url === "/api/works/w1?track_id=t-ar",
        payload: { ...DETAILS, selected_track_id: "t-ar" } },
      get("/api/works/w1", DETAILS),
    ]);
    function Location() {
      const location = useLocation();
      const navigate = useNavigate();
      return <><output data-testid="location">{location.pathname + location.search}</output>
        <button type="button" onClick={() => navigate(-1)}>Go back</button></>;
    }
    const user = userEvent.setup();
    renderWithProviders(<><WorkScreen workId="w1" /><Location /></>, { route: "/works/w1?track=t-en" });
    await screen.findByRole("heading", { level: 1 });
    await user.click(screen.getByRole("tab", { name: /sources/i }));
    await user.click(await screen.findByRole("button", { name: /mangadex/i }));
    expect(screen.getByTestId("location")).toHaveTextContent("/works/w1?track=t-ar");
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/works/w1?track=t-en");
    expect(calls.at(-1)?.url).toBe("/api/works/w1?track_id=t-en");
  });
  it("follows the selected language and source track with the required API body", async () => {
    const calls = mockApi([
      get("/api/works/w1", { ...DETAILS, selected_track_id: "t-ar" }),
      post("/api/follows/w1", { work_id: "w1" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    await user.click(await screen.findByRole("button", { name: /^follow$/i }));
    expect(calls).toContainEqual({
      url: "/api/follows/w1", method: "POST",
      body: { language: "ar", source_id: "mangadex", track_id: "t-ar" },
    });
  });

  it("unfollows only the selected language", async () => {
    const calls = mockApi([
      get("/api/works/w1", { ...DETAILS, selected_track_id: "t-ar",
        follow: { following: true, preferred_source_id: "mangadex", track_id: "t-ar", language: "ar",
          last_successful_at: null } }),
      del("/api/follows/w1", { undo_token: "undo" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    await user.click(await screen.findByRole("button", { name: /^unfollow$/i }));
    expect(calls).toContainEqual({ url: "/api/follows/w1?language=ar", method: "DELETE", body: undefined });
  });

  it("offers to follow a different track in the same language by changing the preferred source", async () => {
    const alternate = { id: "t-en-other", source_id: "other", language: "en", kind: "source",
      availability: "available", unit_count: 3 };
    const calls = mockApi([
      get("/api/works/w1", { ...DETAILS, tracks: [...DETAILS.tracks, alternate],
        selected_track_id: alternate.id,
        follow: { following: true, preferred_source_id: "local", track_id: "t-en", language: "en",
          last_successful_at: null } }),
      post("/api/follows/w1/preferred-source", { work_id: "w1" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-en-other" });
    const follow = await screen.findByRole("button", { name: /^follow$/i });
    expect(follow).toHaveAttribute("aria-pressed", "false");
    await user.click(follow);
    expect(calls).toContainEqual({ url: "/api/follows/w1/preferred-source", method: "POST",
      body: { language: "en", source_id: "other", track_id: "t-en-other" } });
  });

  it("keeps the follow action available and reports a failed request", async () => {
    mockApi([get("/api/works/w1", DETAILS),
      post("/api/follows/w1", { error: { message: "Follow could not be saved" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /^follow$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Follow could not be saved");
    expect(screen.getByRole("button", { name: /^follow$/i })).toBeInTheDocument();
  });
  it("reports a failed unit download without losing the reading index", async () => {
    mockApi([get("/api/works/w1", DETAILS),
      post("/api/downloads", { error: { message: "Download unavailable" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    const index = await screen.findByRole("list", { name: /^chapters$/i });
    await user.click(within(index).getByRole("button", { name: /^download$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Download unavailable");
    expect(within(index).getByText("Chapter 3.5")).toBeInTheDocument();
  });
  it("lets someone recheck a genuinely empty catalogue from Sources", async () => {
    const empty = { ...DETAILS, units: [], continue_unit_id: null,
                    tracks: [{ ...DETAILS.tracks[1], unit_count: 0 }], selected_track_id: "t-ar" };
    const calls = mockApi([post("/api/tracks/t-ar/catalog/refresh", { track_id: "t-ar", state: "trusted", unit_count: 0,
                                                                    reason: null }),
                           get("/api/works/w1", empty)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    expect(await screen.findByText(/no readable chapters/i)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /sources/i }));
    await user.click(await screen.findByRole("button", { name: /refresh chapter list/i }));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/tracks/t-ar/catalog/refresh"
                                               && c.method === "POST")).toHaveLength(2));
    // The page's own first look may share what the source just sent; what a person asks for never does.
    expect(calls.filter((c) => c.url === "/api/tracks/t-ar/catalog/refresh").map((c) => c.body))
      .toEqual([{ first: true }, undefined]);
    expect(screen.getByRole("status")).toHaveTextContent(/no readable chapters/i);
  });

  it("checks an empty source track once when opened directly and shows its recovered units", async () => {
    const empty = { ...DETAILS, units: [], continue_unit_id: null,
      tracks: [{ ...DETAILS.tracks[1], unit_count: 0 }], selected_track_id: "t-ar" };
    const recovered = { ...empty, units: [{ ...DETAILS.units[0], id: "u-ar", title: "Chapter 1" }],
      tracks: [{ ...DETAILS.tracks[1], unit_count: 1 }], continue_unit_id: "u-ar" };
    let refreshes = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/works/w1?track_id=t-ar") return Response.json(refreshes ? recovered : empty);
      if (url === "/api/tracks/t-ar/catalog/refresh" && init?.method === "POST") {
        refreshes += 1;
        return Response.json({ track_id: "t-ar", state: "trusted", unit_count: 1, reason: null });
      }
      return Response.json({ error: { code: "NOT_STUBBED", message: url } }, { status: 404 });
    }));
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    expect(await screen.findByRole("link", { name: /chapter 1/i })).toBeInTheDocument();
    expect(refreshes).toBe(1);
  });

  it("explains an incomplete catalogue and retries it without losing the book", async () => {
    const empty = { ...DETAILS, units: [], continue_unit_id: null,
      tracks: [{ ...DETAILS.tracks[1], unit_count: 0 }], selected_track_id: "t-ar" };
    const calls = mockApi([get("/api/works/w1", empty),
      post("/api/tracks/t-ar/catalog/refresh", { track_id: "t-ar", state: "incomplete",
        unit_count: 0, reason: "server_error" })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/stopped before sending every chapter/i);
    expect(screen.getByRole("heading", { name: "The Irregular Chronicle" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /refresh chapter list/i }));
    await waitFor(() => expect(calls.filter(c => c.method === "POST" &&
      c.url === "/api/tracks/t-ar/catalog/refresh")).toHaveLength(2));
  });

  it("distinguishes a complete empty catalogue from a failed check", async () => {
    const empty = { ...DETAILS, units: [], continue_unit_id: null,
      tracks: [{ ...DETAILS.tracks[1], unit_count: 0 }], selected_track_id: "t-ar" };
    mockApi([get("/api/works/w1", empty),
      post("/api/tracks/t-ar/catalog/refresh", { track_id: "t-ar", state: "trusted",
        unit_count: 0, reason: null })]);
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });
    expect(await screen.findByText(/no readable chapters/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /find reading languages/i })).toBeInTheDocument();
  });


  it("shows the selected track's cover, and the placeholder when it cannot load", async () => {
    const cover = "/api/covers?source=mangadex&url=https%3A%2F%2Fuploads.mangadex.org%2Fc.jpg";
    mockApi([get("/api/works/w1", { ...DETAILS, cover_url: cover })]);
    const { container } = renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });
    const img = container.querySelector(".work__cover img")!;
    expect(img).toHaveAttribute("src", `${cover}&now=1`);
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.error(img);
    expect(container.querySelector(".work__cover img")).toBeNull();
  });

  it("changes the cover when another track is chosen", async () => {
    const enCover = "/api/covers?source=local&url=https%3A%2F%2Fa.example%2Fen.jpg";
    const arCover = "/api/covers?source=mangadex&url=https%3A%2F%2Fa.example%2Far.jpg";
    // The shared stub helper ignores query strings, so this route tells the two tracks apart itself.
    mockApi([{ match: (url: string) => url === "/api/works/w1?track_id=t-ar",
               payload: { ...DETAILS, selected_track_id: "t-ar", cover_url: arCover } },
             get("/api/works/w1", { ...DETAILS, cover_url: enCover })]);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });
    expect(container.querySelector(".work__cover img")).toHaveAttribute("src", `${enCover}&now=1`);
    await user.click(screen.getByRole("tab", { name: /sources/i }));
    await user.click(await screen.findByRole("button", { name: /mangadex/i }));
    await screen.findByText((_, el) => el?.getAttribute?.("src") === `${arCover}&now=1`);
  });


  it("opens the track the reader sent it to, rather than the preferred one", async () => {
    // §26.16: when the reader cannot confidently find this unit elsewhere, it offers that source's
    // track instead. The link has to actually land on that track.
    const calls = mockApi([get("/api/works/w1", { ...DETAILS, selected_track_id: "t-ar" })]);
    renderWithProviders(<WorkScreen workId="w1" />, { route: "/works/w1?track=t-ar" });

    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });
    expect(calls.some((call) => call.url === "/api/works/w1?track_id=t-ar")).toBe(true);
  });

  it("gives its tabs something to control, so a screen reader can follow them", async () => {
    // role="tab" without a tabpanel leaves assistive technology with a control that points nowhere:
    // the tabs were announced but the panel they switch was never associated with them (I-19).
    mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    const sources = screen.getByRole("tab", { name: /sources/i });
    await user.click(sources);
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAccessibleName(/sources/i);
    expect(within(panel).getByText(/mangadex/i)).toBeInTheDocument();
  });

  it("presents the work with its primary actions", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    renderWithProviders(<WorkScreen workId="w1" />);

    expect(await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" })).toBeInTheDocument();
    expect(screen.getByText("A. Writer")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /continue/i })).toHaveAttribute("href", "/read/u2?work=w1&track=t-en");
    for (const action of [/follow/i, /favorite/i, /pin/i]) {
      expect(screen.getByRole("button", { name: action })).toBeInTheDocument();
    }
  });

  it("lists reading units as an index in source order, never renumbering them", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    renderWithProviders(<WorkScreen workId="w1" />);

    const list = await screen.findByRole("list", { name: /^chapters$/i });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Prologue");
    expect(items[1]).toHaveTextContent("Chapter 3.5");
    expect(items[1]).toHaveTextContent("3.5");
  });

  it("shows which units are on this device and which are not", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    renderWithProviders(<WorkScreen workId="w1" />);
    const list = await screen.findByRole("list", { name: /^chapters$/i });
    const items = within(list).getAllByRole("listitem");
    expect(within(items[0]!).getByText(/downloaded/i)).toBeInTheDocument();
    expect(within(items[1]!).getByRole("button", { name: /download/i })).toBeInTheDocument();
  });

  it("changes the source or language only when asked, and says what it changed to", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1 });

    const sources = screen.getByRole("tab", { name: /sources/i });
    await user.click(sources);
    const arabic = await screen.findByRole("button", { name: /mangadex.*arabic|arabic.*mangadex/i });
    await user.click(arabic);
    expect(calls.some((call) => call.url.includes("track_id=t-ar"))).toBe(true);
  });

  it("adds to the shelf through the library, not by guessing", async () => {
    const calls = mockApi([
      get("/api/works/w1", { ...DETAILS, shelf: { ...DETAILS.shelf, on_shelf: false } }),
      post("/api/shelf/w1", { work_id: "w1" }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1 });

    await user.click(screen.getByRole("button", { name: /add to shelf/i }));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/shelf/w1")).toBe(true);
  });

  it("explains rather than blanks out when the work is unknown", async () => {
    mockApi([get("/api/works/w1", { error: { code: "WORK_NOT_FOUND", message: "This work is not in your library." } }, 404)]);
    renderWithProviders(<WorkScreen workId="w1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not in your library/i);
  });

  // §22, §47, §23/INV-10: removing from the Shelf is a decision the reader makes with the facts in front
  // of them, and it never touches Follow or progress unless they asked for that separately.
  const SUMMARY = { work_id: "w1", files: 12, bytes: 48_000_000, has_progress: true, is_followed: true };

  it("asks before removing a work that has files or progress, and says what stays", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    const dialog = await screen.findByRole("dialog", { name: /remove from shelf/i });

    expect(dialog).toHaveTextContent(/12 downloaded files/i);
    expect(dialog).toHaveTextContent(/reading progress/i);
    expect(dialog).toHaveTextContent(/still following/i);
    expect(within(dialog).getByRole("button", { name: /keep the files/i })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /delete the files/i })).toBeInTheDocument();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("keeps the files when that is the choice", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY),
                           del("/api/shelf/w1", { ...SUMMARY })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    const dialog = await screen.findByRole("dialog", { name: /remove from shelf/i });
    await user.click(within(dialog).getByRole("button", { name: /keep the files/i }));

    const removal = calls.find((call) => call.method === "DELETE");
    expect(removal?.url).toBe("/api/shelf/w1?delete_files=false");
  });

  it("deletes the files only when that is the explicit choice", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY),
                           del("/api/shelf/w1", { ...SUMMARY, deleted_files: 12 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    const dialog = await screen.findByRole("dialog", { name: /remove from shelf/i });
    await user.click(within(dialog).getByRole("button", { name: /delete the files/i }));

    const removal = calls.find((call) => call.method === "DELETE");
    expect(removal?.url).toBe("/api/shelf/w1?delete_files=true");
  });

  it("removes at once when there is nothing to lose", async () => {
    const calls = mockApi([
      get("/api/works/w1", DETAILS),
      get("/api/shelf/w1/removal-summary",
          { work_id: "w1", files: 0, bytes: 0, has_progress: false, is_followed: false }),
      del("/api/shelf/w1", { work_id: "w1", files: 0, bytes: 0, has_progress: false, is_followed: false }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    expect(screen.queryByRole("dialog", { name: /remove from shelf/i })).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === "DELETE" && call.url.startsWith("/api/shelf/w1"))).toBe(true);
  });

  it("changes nothing when the removal is cancelled", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    const dialog = await screen.findByRole("dialog", { name: /remove from shelf/i });
    await user.click(within(dialog).getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("dialog", { name: /remove from shelf/i })).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(screen.getByRole("button", { name: /^more$/i })).toBeInTheDocument();
  });

  it("marks a work completed, and offers — never performs — deleting its files", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS),
                           get("/api/shelf/w1/removal-summary", SUMMARY),
                           post("/api/shelf/w1", { work_id: "w1", favorite: false, pinned: false,
                                                   completed: true }),
                           del("/api/works/w1/files", { work_id: "w1", deleted_files: 12 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /mark completed/i }));
    expect(calls.find((call) => call.method === "POST" && call.url === "/api/shelf/w1")?.body)
      .toEqual({ completed: true });

    const offer = await screen.findByRole("dialog", { name: /completed/i });
    expect(screen.getByRole("button", { name: /mark as not completed/i })).toHaveAttribute("aria-pressed", "true");
    expect(offer).toHaveTextContent(/progress/i);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    await user.click(within(offer).getByRole("button", { name: /keep the files/i }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("keeps a work uncompleted and reports a failed completion POST", async () => {
    mockApi([get("/api/works/w1", DETAILS),
      post("/api/shelf/w1", { error: { message: "Completion was not saved" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /mark completed/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Completion was not saved");
    expect(screen.getByRole("button", { name: /mark completed/i })).toHaveAttribute("aria-pressed", "false");
  });

  it("retains completed state when summary fails, then retries only the summary", async () => {
    let summaryAttempts = 0;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/works/w1") return Promise.resolve(Response.json(DETAILS));
      if (url === "/api/shelf/w1" && method === "POST") return Promise.resolve(Response.json({ work_id: "w1" }));
      if (url === "/api/shelf/w1/removal-summary") {
        return Promise.resolve(++summaryAttempts === 1
          ? Response.json({ error: { message: "Summary unavailable" } }, { status: 503 })
          : Response.json(SUMMARY));
      }
      return Promise.resolve(Response.json({}));
    }));
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /mark completed/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/cleanup information/i);
    expect(screen.getByRole("button", { name: /mark as not completed/i })).toHaveAttribute("aria-pressed", "true");
    expect(calls.filter(call => call === "POST /api/shelf/w1")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /retry cleanup information/i }));
    expect(await screen.findByRole("dialog", { name: /completed/i })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.filter(call => call === "POST /api/shelf/w1")).toHaveLength(1);
    expect(calls.filter(call => call === "GET /api/shelf/w1/removal-summary")).toHaveLength(2);
  });

  it("does not offer file deletion when an old summary arrives after completion is undone", async () => {
    let answerSummary!: (response: Response) => void;
    const summary = new Promise<Response>(resolve => { answerSummary = resolve; });
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/works/w1") return Promise.resolve(Response.json(DETAILS));
      if (url === "/api/shelf/w1/removal-summary") return summary;
      return Promise.resolve(Response.json({ work_id: "w1" }));
    }));
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await user.click(await screen.findByRole("button", { name: /mark completed/i }));
    await waitFor(() => expect(calls).toContain("GET /api/shelf/w1/removal-summary"));
    await user.click(screen.getByRole("button", { name: /mark as not completed/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /mark completed/i }))
      .toHaveAttribute("aria-pressed", "false"));
    await act(async () => { answerSummary(Response.json(SUMMARY)); });
    expect(screen.queryByRole("dialog", { name: /completed/i })).toBeNull();
    expect(calls).not.toContain("DELETE /api/works/w1/files");
  });

  it("does not show Work A's late file offer on Work B", async () => {
    let answerSummary!: (response: Response) => void;
    const summary = new Promise<Response>(resolve => { answerSummary = resolve; });
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/works/w1") return Promise.resolve(Response.json(DETAILS));
      if (url === "/api/works/w2") return Promise.resolve(Response.json({ ...DETAILS,
        work: { ...DETAILS.work, id: "w2", title: "Second Work" } }));
      if (url === "/api/shelf/w1/removal-summary") return summary;
      return Promise.resolve(Response.json({ work_id: "w1" }));
    }));
    function Host() {
      const [id, setId] = useState("w1");
      return <><button onClick={() => setId("w2")}>Go to Work B</button><WorkScreen workId={id} /></>;
    }
    const user = userEvent.setup();
    renderWithProviders(<Host />);
    await user.click(await screen.findByRole("button", { name: /mark completed/i }));
    await waitFor(() => expect(calls).toContain("GET /api/shelf/w1/removal-summary"));
    await user.click(screen.getByRole("button", { name: "Go to Work B" }));
    expect(await screen.findByRole("heading", { name: "Second Work" })).toBeInTheDocument();
    await act(async () => { answerSummary(Response.json(SUMMARY)); });
    expect(screen.queryByRole("dialog", { name: /completed/i })).toBeNull();
    expect(calls).not.toContain("DELETE /api/works/w2/files");
  });

  it("says the same things in Arabic, where the interface mirrors", async () => {
    mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { language: "ar" });
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: "المزيد" }));
    await user.click(screen.getByRole("button", { name: "أزِل من الرف" }));
    const dialog = await screen.findByRole("dialog", { name: "أزِل من الرف" });

    expect(dialog).toHaveTextContent(/سيُزال .*من رفّك/);          // what is removed
    expect(dialog).toHaveTextContent(/12 ملفًا منزَّلًا .*على هذا الجهاز/);   // what stays
    expect(dialog).toHaveTextContent("يبقى تقدّم قراءتك.");         // your progress stays
    expect(within(dialog).getByRole("button", { name: "أبقِ الملفات" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "احذف الملفات" })).toBeInTheDocument();
  });

  it("reports the deletions the library actually made, not the ones it predicted", async () => {
    // The summary is a forecast: a file OneShelf refuses to touch is not deleted, so the count it
    // reports afterwards must come from the library's answer (§47 — no claimed deletion that did not
    // happen).
    mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY),
             del("/api/shelf/w1", { ...SUMMARY, deleted_files: 9 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /^more$/i }));
    await user.click(screen.getByRole("button", { name: /remove from shelf/i }));
    const dialog = await screen.findByRole("dialog", { name: /remove from shelf/i });
    await user.click(within(dialog).getByRole("button", { name: /delete the files/i }));

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(/9 files deleted/i);
    expect(notice).not.toHaveTextContent(/12 files deleted/i);
  });

  it("reports the same way when Completed offers to delete the files", async () => {
    mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY),
             post("/api/shelf/w1", { work_id: "w1", favorite: false, pinned: false, completed: true }),
             del("/api/works/w1/files", { work_id: "w1", deleted_files: 9 })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: /mark completed/i }));
    const offer = await screen.findByRole("dialog", { name: /completed/i });
    await user.click(within(offer).getByRole("button", { name: /delete the files/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/9 files deleted/i);
  });

  it("counts one file as one file, in both languages", async () => {
    const one = { work_id: "w1", files: 1, bytes: 856, has_progress: true, is_followed: false };
    mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", one)]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />, { language: "ar" });
    await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" });

    await user.click(screen.getByRole("button", { name: "المزيد" }));
    await user.click(screen.getByRole("button", { name: "أزِل من الرف" }));
    const dialog = await screen.findByRole("dialog", { name: "أزِل من الرف" });

    expect(dialog).toHaveTextContent("ملف منزَّل واحد");     // one file, not "1 ملفات"
    expect(dialog).not.toHaveTextContent("1 ملفات");
  });
});

it('includes the selected work and track in every reading link', async () => {
  mockApi([get('/api/works/w1', DETAILS)]);
  renderWithProviders(<WorkScreen workId="w1" />);
  expect(await screen.findByRole('link', { name: /^continue$/i })).toHaveAttribute('href', '/read/u2?work=w1&track=t-en');
  expect(screen.getByRole('link', { name: /prologue/i })).toHaveAttribute('href', '/read/u1?work=w1&track=t-en');
});


it("keeps online-only source reading available without offering downloads", async () => {
  mockApi([get("/api/works/w1", { ...DETAILS, tracks: DETAILS.tracks.map(track => ({ ...track, can_download: false })) })]);
  renderWithProviders(<WorkScreen workId="w1" />);
  expect(await screen.findByRole("link", { name: "Continue" })).toBeInTheDocument();
  // Deleting a file already on the device is still offered; fetching one is not.
  expect(screen.queryByRole("button", { name: /^download/i })).not.toBeInTheDocument();
});


describe("Details that arrive after opening", () => {
  it("re-reads the Work when its details are saved", async () => {
    // A deferred open lands here before the source has described the work; `work.changed` says it now has.
    const calls = mockApi([get("/api/works/w1", DETAILS)]);
    const { emit } = renderLive(<WorkScreen workId="w1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" })).toBeInTheDocument();
    const before = calls.filter(c => c.url.startsWith("/api/works/w1")).length;
    act(() => { emit("work.changed", { work_id: "w1" }); });
    await waitFor(() => expect(calls.filter(c => c.url.startsWith("/api/works/w1")).length).toBe(before + 1),
                  { timeout: 2000 });
  });
});

describe("Following that downloads", () => {
  const followed = { ...DETAILS, selected_track_id: "t-ar",
    follow: { following: true, preferred_source_id: "mangadex", track_id: "t-ar", language: "ar",
              last_successful_at: null, auto_download: false } };

  it("offers to download new chapters by themselves while the work is followed", async () => {
    const calls = mockApi([get("/api/works/w1", followed),
      post("/api/follows/w1/auto-download", { work_id: "w1", auto_download: true })]);
    const user = userEvent.setup();
    renderWithProviders(<WorkScreen workId="w1" />);
    const toggle = await screen.findByRole("checkbox", { name: /download new chapters automatically/i });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(calls.find((call) => call.url === "/api/follows/w1/auto-download")?.body)
      .toEqual({ enabled: true, language: "ar" });
    expect(toggle).toBeChecked();
  });

  it("does not offer it for a work that is not followed", async () => {
    mockApi([get("/api/works/w1", { ...DETAILS, selected_track_id: "t-ar" })]);
    renderWithProviders(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("checkbox", { name: /download new chapters automatically/i })).toBeNull();
  });
});
