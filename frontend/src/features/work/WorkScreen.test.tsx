/** Master §32.8, §4, §22, §47: a work's page reads on with one press, and keeps its chapters, actions and sources straight. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocation, useNavigate } from "react-router-dom";

import { toast, Toasts } from "@/components/Toast";
import { renderLive, renderWithProviders, type TestOptions } from "@/test/render";
import { del, get, mockApi, post } from "@/test/http";
import { setViewport } from "@/test/viewport";
import { WorkScreen } from "./WorkScreen";

const who = vi.hoisted(() => ({ manages: true }));
vi.mock("@/app/accounts", async (original) => {
  const real = await original<typeof import("@/app/accounts")>();
  return { ...real, useAccounts: () => { const known = real.useAccounts(); return { ...known, account: { ...known.account, is_manager: who.manages } }; } };
});

const DETAILS = {
  work: {
    id: "w1", title: "The Irregular Chronicle", original_title: null, creator: "A. Writer",
    description: "A quiet story.", content_type: "manga", content_type_source: "source", aliases: [],
  },
  shelf: { on_shelf: true, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [
    { id: "t-en", source_id: "local", language: "en", kind: "local", availability: "available", unit_count: 2 },
    { id: "t-ar", source_id: "mangadex", language: "ar", kind: "source", availability: "available", unit_count: 5,
      listing_id: "l-ar" },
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

/** A source track is chosen: everything can be asked of it. */
const ONLINE = { ...DETAILS, selected_track_id: "t-ar" };
const FOLLOWED = { ...ONLINE, follow: { following: true, preferred_source_id: "mangadex", track_id: "t-ar", language: "ar", last_successful_at: null, auto_download: false } };
const SUMMARY = { work_id: "w1", files: 12, bytes: 48_000_000, has_progress: true, is_followed: true, others_with_it: null };
/** A followed series, read up to the chapter before `at`, which was left on page 8 of 20. Its last two are new from 199 on. */
const series = (count: number, at: number) => ({ ...FOLLOWED, continue_unit_id: `c${at}`,
  units: Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return { id: `c${number}`, title: `Chapter ${number}`, number: String(number), unit_type: "chapter", volume: null, order: number, release_date: null,
             availability: "available", url: null, downloaded: false, formats: [], is_new: number >= 199,
             read_state: number < at ? "read" : number === at ? "partial" : "unread", fraction: number < at ? 1 : number === at ? 0.4 : 0, read_at: null };
  }) });
const place = (unit: string) => get(`/api/reader/units/${unit}/progress`, { read_state: "partial", fraction: 0.4, locator: { page: 8 }, revision: 1 });

// At most two words are shown, and they outlive a page: these push out what the test before this one left.
beforeEach(() => { toast.success("…"); toast.success("…"); });
afterEach(() => { vi.unstubAllGlobals(); who.manages = true; window.localStorage.clear(); });

const show = (options: TestOptions = {}) => renderWithProviders(<><WorkScreen workId="w1" /><Toasts /></>, options);
const list = () => screen.findByRole("list", { name: /^chapters$/i });
const rows = async () => within(await list()).getAllByRole("listitem");
const names = async () => (await rows()).map((row) => row.querySelector(".chapter__name")!.textContent);
const MORE = /^more\b(?! about)/i;
/** Opens one of the page's menus and presses an entry in it. */
const pick = async (user: UserEvent, menu: RegExp, entry: RegExp) => {
  await user.click(await screen.findByRole("button", { name: menu }));
  await user.click(await screen.findByRole("menuitem", { name: entry }));
};

it.each([["mobile", 1], ["desktop", 0]] as const)("has a way back to the shelf at the top on a phone alone: %s", async (viewport, links) => {
  setViewport(viewport);
  mockApi([get("/api/works/w1", DETAILS)]);
  renderWithProviders(<WorkScreen workId="w1" />);
  await screen.findByRole("heading", { level: 1, name: DETAILS.work.title });
  const back = screen.queryAllByRole("link", { name: "My Shelf" });
  expect(back).toHaveLength(links);
  if (links > 0) expect(back[0]).toHaveAttribute("href", "/shelf");
  setViewport("desktop");
});

it("offers the chapters to download in words that are right for every count", async () => {
  mockApi([get("/api/works/w1", series(14, 1)), place("c1")]);
  renderWithProviders(<WorkScreen workId="w1" />, { language: "ar" });
  await userEvent.click(await screen.findByRole("button", { name: "نزّل" }));
  expect(await screen.findByText("نزّل كل الفصول (14)")).toBeInTheDocument();
  expect(screen.getByText("نزّل الفصول التالية (10)")).toBeInTheDocument();
});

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
    return () => calls.filter((call) => call.url.startsWith("/api/reader/units/") && !call.url.endsWith("/progress")).map((call) => call.url);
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

describe("Reading on", () => {
  it("is one press away, and says which chapter it will be", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    show();
    expect(await screen.findByRole("link", { name: "Continue chapter 3.5" })).toHaveAttribute("href", "/read/u2?work=w1&track=t-en");
    expect(screen.getByRole("link", { name: /prologue/i })).toHaveAttribute("href", "/read/u1?work=w1&track=t-en");
  });

  it.each([
    ["a work nobody has begun", "unread", "Start chapter 3.5"],
    ["a work that has been read to its end", "read", "Read chapter 3.5 again"],
  ])("says what it is for %s", async (_, state, words) => {
    mockApi([get("/api/works/w1", { ...DETAILS, units: DETAILS.units.map((unit) => ({ ...unit, read_state: state })) })]);
    show();
    expect(await screen.findByRole("link", { name: words })).toBeInTheDocument();
  });

  it("speaks of the book and not of chapters when the work is one file", async () => {
    mockApi([get("/api/works/w1", { ...ONLINE, work: { ...DETAILS.work, content_type: "book" },
                                    units: [{ ...DETAILS.units[1], title: "The Irregular Chronicle", number: "1" }] }),
             post("/api/downloads", { batch_id: "b1" })]);
    const user = userEvent.setup();
    show();
    expect(await screen.findByRole("link", { name: "Continue reading" })).toBeInTheDocument();
    expect(screen.getByText("50% read")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: /^chapters$/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Download" }));       // one file: nothing to choose, so it is fetched
    expect(await screen.findByRole("button", { name: "Downloading" })).toBeDisabled();
  });

  it("leads to the source's own page when OneShelf may only list the work", async () => {
    mockApi([get("/api/works/w1", { ...ONLINE, tracks: DETAILS.tracks.map((track) => ({ ...track, kind: "source", delivers: false, listing_url: "https://a.example/b" })) })]);
    show();
    expect(await screen.findByRole("link", { name: /open on/i })).toHaveAttribute("href", "https://a.example/b");
    expect(screen.queryByRole("link", { name: /^continue/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^download/i })).toBeNull();
  });

  it("keeps a source that may only be read online readable, without offering downloads", async () => {
    mockApi([get("/api/works/w1", { ...ONLINE, tracks: DETAILS.tracks.map((track) => ({ ...track, can_download: false })) })]);
    show();
    expect(await screen.findByRole("link", { name: /^continue/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^download/i })).toBeNull();
  });
});

describe("The chapters", () => {
  it("stand in the source's order with its numbers, each name said once", async () => {
    mockApi([get("/api/works/w1", { ...DETAILS, units: [...DETAILS.units, { ...DETAILS.units[1], id: "u3", title: "Chapter 4: The Well", number: "4", read_state: "unread" }] })]);
    show();
    expect(await names()).toEqual(["Prologue", "Chapter 3.5", "Chapter 4The Well"]);
    expect(screen.getByText("3 chapters, 1 read")).toBeInTheDocument();
  });

  it("say where you stopped, which are read, and mark only the one you are in", async () => {
    mockApi([get("/api/works/w1", DETAILS), place("u2")]);
    show();
    const [prologue, current] = await rows();
    await waitFor(() => expect(current).toHaveTextContent("You stopped at page 8 of 20"));
    expect(current).toHaveAttribute("aria-current", "true");
    expect(prologue).not.toHaveAttribute("aria-current");
    expect(within(prologue!).getByRole("link")).toHaveAccessibleName(/^prologue\s*read$/i);
  });

  it("show what is on this device, and fetch one that is not", async () => {
    const calls = mockApi([get("/api/works/w1", ONLINE), post("/api/downloads", { batch_id: "b1" })]);
    const user = userEvent.setup();
    show();
    const [prologue, next] = await rows();
    expect(within(prologue!).getByRole("img", { name: "Downloaded" })).toBeInTheDocument();
    await user.click(within(next!).getByRole("button", { name: "Download Chapter 3.5" }));
    expect(calls.find((call) => call.url === "/api/downloads")?.body).toEqual({ unit_ids: ["u2"] });
    expect(within(next!).getByRole("img", { name: "Waiting to be downloaded" })).toBeInTheDocument();
  });

  it("keep the list and say so when a download is refused", async () => {
    mockApi([get("/api/works/w1", ONLINE), post("/api/downloads", { error: { message: "Download unavailable" } }, 503)]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Download Chapter 3.5" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Download unavailable");
    expect(screen.getByRole("button", { name: "Download Chapter 3.5" })).toBeInTheDocument();
  });

  it("open at the one being read, newest first for a followed series, with the rest a press away", async () => {
    mockApi([get("/api/works/w1", series(200, 142)), place("c142")]);
    const user = userEvent.setup();
    show();
    expect((await names()).slice(0, 3)).toEqual(["Chapter 143", "Chapter 142", "Chapter 141"]);
    const rest = screen.getByRole("button", { name: /57 newer chapters/i });
    expect(rest).toHaveTextContent("2 new");
    await user.click(rest);
    expect((await names())[0]).toBe("Chapter 200New");
    await waitFor(async () => expect(await rows()).toHaveLength(200));
  });

  it("stop being new elsewhere once the page is opened, and stay marked here while it is looked at", async () => {
    const api = (seen: boolean) => [get("/api/works/w1", { ...series(200, 199), units: series(200, 199).units.map((unit) => ({ ...unit, is_new: unit.is_new && !seen })) }),
                                    place("c199"), post("/api/follows/w1/seen", { marked: 2 })];
    const calls = mockApi(api(false));
    const { emit } = renderLive(<WorkScreen workId="w1" />);
    await list();
    const said = () => calls.filter((call) => call.url.startsWith("/api/follows/w1/seen"));
    expect(said()).toEqual([{ url: "/api/follows/w1/seen?language=ar", method: "POST", body: undefined }]);
    const again = mockApi(api(true));
    act(() => emit("work.changed", { work_id: "w1" }));
    await waitFor(() => expect(again.some((call) => call.url.startsWith("/api/works/w1"))).toBe(true), { timeout: 2000 });
    expect((await names()).filter((name) => name?.endsWith("New"))).toHaveLength(2);
    expect(again.some((call) => call.url.includes("/seen"))).toBe(false);
  });

  it("say nothing about being seen for a work nobody follows, and nothing to anyone when it cannot be said", async () => {
    const calls = mockApi([get("/api/works/w1", ONLINE)]);
    const { unmount } = show();
    await list();
    expect(calls.some((call) => call.url.includes("/seen"))).toBe(false);
    unmount();
    const failing = mockApi([get("/api/works/w1", FOLLOWED), post("/api/follows/w1/seen", { error: { message: "No" } }, 503)]);
    show();
    await list();
    await waitFor(() => expect(failing.some((call) => call.url.includes("/seen"))).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keep the whole of a title within reach where only its beginning fits", async () => {
    const long = "The Engine Volume Where the Machinist Finally Leaves the Harbour Behind for Good";
    mockApi([get("/api/works/w1", { ...DETAILS, units: [{ ...DETAILS.units[1], title: `Chapter 3.5: ${long}` }, DETAILS.units[0]] })]);
    renderWithProviders(<WorkScreen workId="w1" />, { language: "ar" });
    const title = await screen.findByText(long);
    expect(title).toHaveAttribute("dir", "auto");
    expect(title.closest("a")).toHaveAttribute("title", long);
  });

  it("begin at the first chapter for someone who has not begun and does not follow", async () => {
    const untouched = series(40, 1);
    mockApi([get("/api/works/w1", { ...untouched, follow: DETAILS.follow, units: untouched.units.map((unit) => ({ ...unit, read_state: "unread", fraction: 0 })) })]);
    show();
    expect((await names())[0]).toBe("Chapter 1");
    expect(screen.queryByText(/earlier chapters/i)).toBeNull();
    expect((await rows()).some((row) => row.hasAttribute("aria-current"))).toBe(false);
  });

  it("turn around when asked, and remember it for this work", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    const { unmount } = show();
    await user.click(await screen.findByRole("button", { name: "Newest first" }));
    expect(await names()).toEqual(["Chapter 3.5", "Prologue"]);
    unmount();
    show();
    expect(await names()).toEqual(["Chapter 3.5", "Prologue"]);
  });

  it("can leave out what has been read", async () => {
    mockApi([get("/api/works/w1", series(200, 142)), place("c142")]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Unread only" }));
    await waitFor(async () => expect(await rows()).toHaveLength(59));
    expect((await names()).at(-1)).toBe("Chapter 142");
  });

  it("are all in reach by number, in digits of either language", async () => {
    mockApi([get("/api/works/w1", series(200, 142)), place("c142")]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Go to chapter" }));
    const sheet = screen.getByRole("dialog", { name: "Go to chapter" }), all = within(sheet).getByRole("list"), field = within(sheet).getByRole("searchbox");
    expect(within(all).getAllByRole("listitem")).toHaveLength(200);
    expect(all.querySelector('a[href="/read/c148?work=w1&track=t-ar"]')).toHaveTextContent("148");
    await user.type(field, "١٤");
    const found = within(all).getAllByRole("link").map((link) => link.textContent);
    expect(found[0]).toBe("14");
    expect(found).toContain("148");
    await user.clear(field);
    await user.type(field, "900");
    expect(within(sheet).getByRole("status")).toHaveTextContent("There is no chapter “900” here.");
  });
});

describe("Several chapters at once", () => {
  async function choosing() {
    const some = series(12, 3);
    const calls = mockApi([get("/api/works/w1", { ...some, units: some.units.map((unit, index) => ({ ...unit, downloaded: index > 9 })) }), place("c3"),
      post("/api/downloads", { batch_id: "b1" }), { match: (url, init) => /mark-(un)?read$/.test(url) && init?.method === "POST", payload: {} },
      { match: (url, init) => /^\/api\/units\/c\d+\/files$/.test(url) && init?.method === "DELETE", payload: { deleted_files: 1, freed_bytes: 1000 } }]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Choose several" }));
    await user.click(screen.getByRole("button", { name: /8 newer chapters/i }));
    const tick = (number: number) => screen.getByRole("checkbox", { name: new RegExp(`^Chapter ${number}\\b`) });
    return { calls, user, tick, bar: () => screen.getByRole("region", { name: "Choose several" }) };
  }

  it("takes everything between two of them with Shift, and downloads what is missing", async () => {
    const { calls, user, tick, bar } = await choosing();
    await user.click(tick(11));
    await user.keyboard("{Shift>}");
    await user.click(tick(7));
    await user.keyboard("{/Shift}");
    expect(within(bar()).getByRole("status")).toHaveTextContent("5 chosen");
    await user.click(within(bar()).getByRole("button", { name: "Download" }));
    const sent = calls.find((call) => call.url === "/api/downloads")?.body as { unit_ids: string[] };
    expect(sent.unit_ids).toEqual(["c7", "c8", "c9", "c10"]);                 // 11 is here already
    await waitFor(() => expect(screen.queryByRole("region", { name: "Choose several" })).toBeNull());
  });

  it("marks them read, one after the other, and leaves the read ones alone", async () => {
    const { calls, user, tick, bar } = await choosing();
    for (const number of [2, 3, 4]) await user.click(tick(number));
    await user.click(within(bar()).getByRole("button", { name: "Mark as read" }));
    expect(await screen.findByText("2 chapters marked as read.")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.url).filter((url) => url.includes("mark-")).sort())
      .toEqual(["/api/reader/units/c3/mark-read", "/api/reader/units/c4/mark-read"]);
  });

  it("deletes their files only after saying what stays", async () => {
    const { calls, user, tick, bar } = await choosing();
    await user.click(tick(11));
    await user.click(within(bar()).getByRole("button", { name: "Delete files" }));
    const question = screen.getByRole("dialog");
    expect(question).toHaveTextContent(/stay in the list with your place/i);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(within(question).getByRole("button", { name: /delete/i }));
    await waitFor(() => expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual(["/api/units/c11/files"]));
  });

  it("offers deleting to managers only", async () => {
    who.manages = false;
    const { bar } = await choosing();
    expect(within(bar()).queryByRole("button", { name: "Delete files" })).toBeNull();
    expect(within(bar()).getByRole("button", { name: "Mark as read" })).toBeInTheDocument();
  });
});

describe("Downloading", () => {
  it("asks for every chapter that is not here yet in one go, and says how many", async () => {
    const calls = mockApi([get("/api/works/w1", { ...ONLINE, units: [...DETAILS.units,
      { ...DETAILS.units[1], id: "u3", title: "Chapter 4", number: "4", availability: "unknown" },
      { ...DETAILS.units[1], id: "u4", title: "Unavailable", number: "5", availability: "unavailable" }] }), post("/api/downloads", { batch_id: "b1" })]);
    const user = userEvent.setup();
    show();
    await pick(user, /^download$/i, /download all 2 chapters/i);
    expect(calls.find((call) => call.url === "/api/downloads" && call.method === "POST")?.body).toEqual({ unit_ids: ["u2", "u3"] });
    expect(await screen.findByText("2 chapters will be downloaded.")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^downloading$/i }));
    expect(screen.getByRole("menuitem", { name: /nothing left to download/i })).toBeDisabled();       // not asked for twice
  });

  it("can take only the next ten from where you are", async () => {
    const calls = mockApi([get("/api/works/w1", series(200, 142)), place("c142"), post("/api/downloads", { batch_id: "b1" })]);
    const user = userEvent.setup();
    show();
    await pick(user, /^download$/i, /download the next 10/i);
    const { unit_ids } = calls.find((call) => call.url === "/api/downloads")?.body as { unit_ids: string[] };
    expect([unit_ids[0], unit_ids.at(-1), unit_ids.length]).toEqual(["c142", "c151", 10]);
  });

  it("is not offered for your own files", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    show();
    await list();
    expect(screen.queryByRole("button", { name: /^download/i })).toBeNull();
  });

  it("deletes every download of the work from More, after saying how much and who else has it", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", { ...SUMMARY, files: 3, bytes: 3 * 1024 * 1024, others_with_it: 2 }),
                           del("/api/works/w1/files", { work_id: "w1", deleted_files: 3, freed_bytes: 3 * 1024 * 1024 })]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /delete downloads/i);
    const question = await screen.findByRole("dialog");
    expect(question).toHaveTextContent(/3 files \(\u2068?3\.0 MB\u2069?\)/);
    expect(question).toHaveTextContent(/2 other people have it/i);
    await user.click(within(question).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/works/w1/files")).toBe(true));
  });
});

describe("What only managers may do", () => {
  it("exports from the page, for a manager", async () => {
    mockApi([get("/api/works/w1", DETAILS)]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /^export/i);
    expect(await screen.findByRole("dialog", { name: /export/i })).toBeInTheDocument();
  });

  it("is not shown to anyone else", async () => {
    who.manages = false;
    mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY)]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: /^more about this$/i }));
    expect(screen.queryByRole("button", { name: /different work/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: MORE }));
    expect(screen.queryByRole("menuitem", { name: /delete downloads|join with|export/i })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: /remove from shelf/i }));
    const question = await screen.findByRole("dialog");
    expect(within(question).queryByRole("button", { name: /delete files/i })).toBeNull();
    expect(within(question).getByRole("button", { name: /keep files/i })).toBeInTheDocument();
  });

  it("joins a work that is on the shelf twice, after asking", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), post("/api/mappings/merge", {}),
      get("/api/shelf", { entries: [{ work_id: "w1", title: "The Irregular Chronicle" }, { work_id: "w2", title: "Irregular Chronicle, the" }, { work_id: "w3", title: "Another" }] })]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /join with/i);
    await user.type(await screen.findByRole("searchbox"), "irreg");
    expect(screen.queryByRole("button", { name: "The Irregular Chronicle" })).toBeNull();          // not with itself
    await user.click(await screen.findByRole("button", { name: "Irregular Chronicle, the" }));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(calls.find((call) => call.url === "/api/mappings/merge")?.body).toEqual({ work_id: "w1", other_work_id: "w2" }));
  });
});

describe("New chapters", () => {
  it("are told of from the chosen language and source, and can be downloaded by themselves", async () => {
    const calls = mockApi([get("/api/works/w1", ONLINE), post("/api/follows/w1", { work_id: "w1" }), post("/api/follows/w1/auto-download", {})]);
    const user = userEvent.setup();
    show({ route: "/works/w1?track=t-ar" });
    await user.click(await screen.findByRole("button", { name: /^notify me/i }));
    expect(calls).toContainEqual({ url: "/api/follows/w1", method: "POST", body: { language: "ar", source_id: "mangadex", track_id: "t-ar" } });
    await user.click(await screen.findByRole("button", { name: /download new chapters by themselves/i }));
    expect(calls.find((call) => call.url === "/api/follows/w1/auto-download")?.body).toEqual({ enabled: true, language: "ar" });
  });

  it("have their own switches once they are told of, and stopping touches this language only and can be undone", async () => {
    const calls = mockApi([get("/api/works/w1", FOLLOWED), post("/api/follows/w1/auto-download", {}), del("/api/follows/w1", { undo_token: "token" }), post("/api/follows/undo", {})]);
    const user = userEvent.setup();
    show({ route: "/works/w1?track=t-ar" });
    await user.click(await screen.findByRole("button", { name: /^notifying you/i }));
    const sheet = screen.getByRole("dialog", { name: "New chapters" });
    await user.click(within(sheet).getByRole("switch", { name: /download new chapters/i }));
    expect(calls.find((call) => call.url === "/api/follows/w1/auto-download")?.body).toEqual({ enabled: true, language: "ar" });
    await user.click(within(sheet).getByRole("switch", { name: /notify me/i }));
    expect(calls).toContainEqual({ url: "/api/follows/w1?language=ar", method: "DELETE", body: undefined });
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(calls.find((call) => call.url === "/api/follows/undo")?.body).toEqual({ undo_token: "token" });
  });

  it("move to another source of the same language instead of being told twice", async () => {
    const other = { id: "t-en-other", source_id: "other", language: "en", kind: "source", availability: "available", unit_count: 3 };
    const calls = mockApi([get("/api/works/w1", { ...DETAILS, tracks: [...DETAILS.tracks, other], selected_track_id: other.id,
      follow: { following: true, preferred_source_id: "local", track_id: "t-en", language: "en", last_successful_at: null } }), post("/api/follows/w1/preferred-source", {})]);
    const user = userEvent.setup();
    show({ route: "/works/w1?track=t-en-other" });
    const tell = await screen.findByRole("button", { name: /^notify me/i });
    expect(tell).toHaveAttribute("aria-pressed", "false");
    await user.click(tell);
    expect(calls).toContainEqual({ url: "/api/follows/w1/preferred-source", method: "POST", body: { language: "en", source_id: "other", track_id: "t-en-other" } });
  });

  it("stay off, and say why, when the library refuses", async () => {
    mockApi([get("/api/works/w1", ONLINE), post("/api/follows/w1", { error: { message: "Follow could not be saved" } }, 503)]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: /^notify me/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Follow could not be saved");
    expect(screen.getByRole("button", { name: /^notify me/i })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("The shelf", () => {
  it("takes the work with one press", async () => {
    const calls = mockApi([get("/api/works/w1", { ...DETAILS, shelf: { ...DETAILS.shelf, on_shelf: false } }), post("/api/shelf/w1", { work_id: "w1" })]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Add to shelf" }));
    expect(calls.some((call) => call.method === "POST" && call.url === "/api/shelf/w1")).toBe(true);
  });

  it("keeps favourites and pins under More", async () => {
    const shelf = { ...DETAILS.shelf }, sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/shelf/w1" && init?.method === "POST") { const body = JSON.parse(String(init.body)); sent.push(body); Object.assign(shelf, body); }
      return Response.json(String(input) === "/api/works/w1" ? { ...DETAILS, shelf } : {});
    }));
    const user = userEvent.setup();
    show();
    for (const entry of [/add to favourites/i, /remove from favourites/i, /^pin/i, /^unpin/i]) await pick(user, MORE, entry);
    expect(sent).toEqual([{ favorite: true }, { favorite: false }, { pinned: true }, { pinned: false }]);
  });

  it("asks before letting go of a work with files or progress, and says what stays", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY)]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "On shelf" }));
    const question = await screen.findByRole("dialog", { name: /remove .*the irregular chronicle.* from your shelf/i });
    expect(question).toHaveTextContent(/12 downloaded files/i);
    expect(question).toHaveTextContent(/your place in it stays/i);
    expect(question).toHaveTextContent(/still hear about new chapters/i);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(screen.getByRole("button", { name: "On shelf" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each([[/keep files/i, "false", /removed/i], [/delete files/i, "true", /9 files deleted/i]])("does with the files what was chosen: %s", async (answer, deletes, said) => {
    // The library says what it really deleted: fewer than forecast here, and that is what is told (§47).
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY), del("/api/shelf/w1", { ...SUMMARY, deleted_files: 9 })]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /remove from shelf/i);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: answer }));
    expect(calls.find((call) => call.method === "DELETE")?.url).toBe(`/api/shelf/w1?delete_files=${deletes}`);
    expect(await screen.findByText(said)).toBeInTheDocument();
  });

  it("lets go at once when there is nothing to lose", async () => {
    const nothing = { work_id: "w1", files: 0, bytes: 0, has_progress: false, is_followed: false };
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", nothing), del("/api/shelf/w1", nothing)]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "On shelf" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Finishing a work", () => {
  it("is saved, and deleting its files is offered but never done by itself", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/shelf/w1/removal-summary", SUMMARY), post("/api/shelf/w1", {}), del("/api/works/w1/files", { deleted_files: 9, freed_bytes: 1000 })]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /mark as finished/i);
    expect(calls.find((call) => call.method === "POST" && call.url === "/api/shelf/w1")?.body).toEqual({ completed: true });
    await user.click(await screen.findByRole("button", { name: "Delete files" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/works/w1/files")).toBe(true));
    expect(await screen.findByText(/9 files/i)).toBeInTheDocument();
  });

  it("is taken back and explained when the library refuses", async () => {
    mockApi([get("/api/works/w1", DETAILS), post("/api/shelf/w1", { error: { message: "Completion was not saved" } }, 503)]);
    const user = userEvent.setup();
    show();
    await pick(user, MORE, /mark as finished/i);
    expect(await screen.findByRole("alert")).toHaveTextContent("Completion was not saved");
    await user.click(screen.getByRole("button", { name: MORE }));
    expect(screen.getByRole("menuitem", { name: /mark as finished/i })).toBeInTheDocument();
  });

  it.each(["undone", "left for another work"])("offers nothing when the answer comes after it was %s", async (how) => {
    let answer!: (response: Response) => void;
    const late = new Promise<Response>((resolve) => { answer = resolve; }), calls: string[] = [], shelf = { ...DETAILS.shelf };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/api/shelf/w1/removal-summary") return late;
      if (url === "/api/shelf/w1") Object.assign(shelf, JSON.parse(String(init!.body)));
      return Response.json(url === "/api/works/w2" ? { ...DETAILS, work: { ...DETAILS.work, id: "w2", title: "Second Work" } } : { ...DETAILS, shelf });
    }));
    function Host() {
      const [id, setId] = useState("w1");
      return <><button onClick={() => setId("w2")}>Another work</button><WorkScreen workId={id} /><Toasts /></>;
    }
    const user = userEvent.setup();
    renderWithProviders(<Host />);
    await pick(user, MORE, /mark as finished/i);
    await waitFor(() => expect(calls).toContain("GET /api/shelf/w1/removal-summary"));
    if (how === "undone") await pick(user, MORE, /mark as not finished/i);
    else {
      await user.click(screen.getByRole("button", { name: "Another work" }));
      await screen.findByRole("heading", { name: "Second Work" });
    }
    await act(async () => { answer(Response.json(SUMMARY)); });
    expect(screen.queryByRole("button", { name: "Delete files" })).toBeNull();
  });
});

describe("Sources and languages", () => {
  const sources = async (user: UserEvent) => {
    await user.click(await screen.findByRole("button", { name: /^more about this$/i }));
    return screen.getByRole("dialog", { name: /more about this/i });
  };

  it("tell two editions of one source apart, and say when one is no longer there", async () => {
    const edition = (id: string, key: string, more: object = {}) => ({ id, source_id: "gutenberg", language: "en", kind: "source", availability: "available", listing_title: "Frankenstein", listing_key: key, unit_count: 2, ...more });
    mockApi([get("/api/works/w1", { ...DETAILS, selected_track_id: "archived",
      tracks: [edition("first", "edition-1818"), edition("second", "edition-1831"), edition("archived", "edition-1797", { availability: "unavailable", listing_id: null })] })]);
    const user = userEvent.setup();
    show();
    const sheet = await sources(user);
    for (const key of ["1818", "1831", "1797"]) expect(within(sheet).getByText(new RegExp(`Frankenstein.*edition-${key}`))).toBeInTheDocument();
    expect(within(sheet).getByText(/no longer at its source/i)).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /check for chapters/i })).toBeNull();
  });

  it("change only when asked, in the address too, and the cover with them", async () => {
    const covers = { en: "/api/covers?source=local&url=https%3A%2F%2Fa.example%2Fen.jpg", ar: "/api/covers?source=mangadex&url=https%3A%2F%2Fa.example%2Far.jpg" };
    const calls = mockApi([{ match: (url) => url === "/api/works/w1?track_id=t-ar", payload: { ...ONLINE, cover_url: covers.ar } }, get("/api/works/w1", { ...DETAILS, cover_url: covers.en })]);
    function Address() {
      const location = useLocation(), navigate = useNavigate();
      return <><output data-testid="address">{location.search}</output><button type="button" onClick={() => navigate(-1)}>Go back</button></>;
    }
    const user = userEvent.setup();
    const { container } = renderWithProviders(<><WorkScreen workId="w1" /><Address /></>, { route: "/works/w1?track=t-en" });
    const cover = () => container.querySelector(".work__cover img")?.getAttribute("src");
    await waitFor(() => expect(cover()).toBe(`${covers.en}&now=1`));
    await user.click(within(await sources(user)).getByRole("button", { name: /read this one: in arabic/i }));
    expect(screen.getByTestId("address")).toHaveTextContent("?track=t-ar");
    await waitFor(() => expect(cover()).toBe(`${covers.ar}&now=1`));
    fireEvent.error(container.querySelector(".work__cover img")!);
    expect(cover()).toBeUndefined();                                                     // the title on a book, not a broken picture
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByTestId("address")).toHaveTextContent("?track=t-en");
    await waitFor(() => expect(calls.filter((call) => call.url.startsWith("/api/works/w1?")).at(-1)?.url).toBe("/api/works/w1?track_id=t-en"));
  });

  it("open a translation the source has", async () => {
    const empty = { ...DETAILS, units: [], continue_unit_id: null, selected_track_id: "t-ja",
      tracks: [{ id: "t-ja", source_id: "oneshelf.mangadex", language: "ja", kind: "source", availability: "available", unit_count: 0 }] };
    const calls = mockApi([{ match: (url) => url === "/api/works/w1?track_id=t-new", payload: { ...DETAILS, selected_track_id: "t-new",
        tracks: [...empty.tracks, { ...empty.tracks[0], id: "t-new", language: "en", unit_count: 2 }] } },
      get("/api/works/w1", empty), post("/api/tracks/t-ja/catalog/refresh", { state: "trusted", unit_count: 0, reason: null }),
      get("/api/tracks/t-ja/languages", { source_id: "oneshelf.mangadex", listing_key: "manga-1", title: "The Irregular Chronicle", content_type: "manga", languages: ["en", "fr"] }),
      post("/api/listings/open", { work_id: "w1", track_id: "t-new", catalog: "refreshed" })]);
    const user = userEvent.setup();
    show({ route: "/works/w1?track=t-ja" });
    await user.click(within(await sources(user)).getByRole("button", { name: /other languages/i }));
    await user.click(await screen.findByRole("button", { name: "English" }));
    expect(calls).toContainEqual({ url: "/api/listings/open", method: "POST", body: { source_id: "oneshelf.mangadex", listing_key: "manga-1", title: "The Irregular Chronicle", content_type: "manga", language: "en" } });
    expect((await names())[1]).toBe("Chapter 3.5");
  });

  it("explain a translation that cannot be read here", async () => {
    mockApi([get("/api/works/w1", ONLINE), get("/api/tracks/t-ar/languages", { source_id: "mangadex", listing_key: "manga-1", title: "T", content_type: "manga", languages: ["en"] }),
             post("/api/listings/open", { work_id: "w1", track_id: "t-en", catalog: "empty" })]);
    const user = userEvent.setup();
    show();
    const sheet = await sources(user);
    await user.click(within(sheet).getByRole("button", { name: /other languages/i }));
    await user.click(await within(sheet).findByRole("button", { name: "English" }));
    expect(await within(sheet).findByText(/no chapters to read in that language/i)).toBeInTheDocument();
    expect(within(sheet).getByText("You read this one")).toBeInTheDocument();
  });

  it("can part from a work they do not belong to, for managers", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), post("/api/mappings/split", {})]);
    const user = userEvent.setup();
    show();
    await user.click(within(await sources(user)).getByRole("button", { name: /different work/i }));
    await user.click(await screen.findByRole("button", { name: "Separate" }));
    expect(calls.find((call) => call.url === "/api/mappings/split")?.body).toEqual({ listing_id: "l-ar" });
  });

  it("never let an old answer act for the chosen one", async () => {
    let answerArabic!: (response: Response) => void, answerEnglish!: (response: Response) => void, asked = 0;
    const arabic = new Promise<Response>((resolve) => { answerArabic = resolve; }), english = new Promise<Response>((resolve) => { answerEnglish = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("track_id=t-ar")) return arabic;
      if (url.endsWith("track_id=t-en")) return ++asked === 1 ? Response.json(DETAILS) : english;
      return Response.json({});
    }));
    function Go() {
      const navigate = useNavigate();
      return <>{["ar", "en"].map((to) => <button key={to} onClick={() => navigate(`/works/w1?track=t-${to}`)}>{to}</button>)}</>;
    }
    const user = userEvent.setup();
    renderWithProviders(<><WorkScreen workId="w1" /><Go /></>, { route: "/works/w1?track=t-en" });
    await screen.findByRole("link", { name: /^continue/i });
    await user.click(screen.getByRole("button", { name: "ar" }));
    expect(screen.queryByRole("link", { name: /^continue/i })).toBeNull();                 // nothing of the old track can be pressed
    expect(screen.queryByRole("button", { name: /notify/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "en" }));
    await act(async () => { answerArabic(Response.json(ONLINE)); });
    expect(screen.queryByRole("link", { name: /^continue/i })).toBeNull();
    await act(async () => { answerEnglish(Response.json(DETAILS)); });
    expect(await screen.findByRole("link", { name: /^continue/i })).toHaveAttribute("href", "/read/u2?work=w1&track=t-en");
  });
});

describe("A work without chapters", () => {
  const empty = { ...DETAILS, units: [], continue_unit_id: null, tracks: [{ ...DETAILS.tracks[1], unit_count: 0 }], selected_track_id: "t-ar" };
  const refresh = (answer: object) => post("/api/tracks/t-ar/catalog/refresh", { track_id: "t-ar", reason: null, unit_count: 0, ...answer });

  it("looks for them once by itself, and shows what it found", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/catalog/refresh")) { asked += 1; return Response.json({ state: "trusted", unit_count: 1, reason: null }); }
      return Response.json(asked ? { ...empty, units: [{ ...DETAILS.units[0], title: "Chapter 1", number: "1" }], continue_unit_id: "u1" } : empty);
    }));
    show();
    expect(await names()).toEqual(["Chapter 1"]);
    expect(asked).toBe(1);
  });

  it("says that there is nothing in this language, and looks again when asked", async () => {
    const calls = mockApi([refresh({ state: "trusted" }), get("/api/works/w1", empty)]);
    const user = userEvent.setup();
    show();
    expect(await screen.findByText(/nothing to read in arabic/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /sources and languages/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    // The page's own first look may share what the source just sent; what a person asks for never does.
    await waitFor(() => expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([{ first: true }, undefined]));
  });

  it("explains a source that stopped half way, keeps the page, and can try again", async () => {
    const calls = mockApi([refresh({ state: "incomplete", reason: "server_error" }), get("/api/works/w1", empty)]);
    const user = userEvent.setup();
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent(/stopped before sending every chapter/i);
    expect(screen.getByRole("heading", { name: "The Irregular Chronicle" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
  });
});

describe("The page itself", () => {
  it("says what it is in a sentence, and the rest under More about this", async () => {
    mockApi([get("/api/works/w1", { ...ONLINE, work: { ...DETAILS.work, aliases: ["Irregulars"], original_title: "不規則" } })]);
    const user = userEvent.setup();
    show({ language: "ar" });
    expect(await screen.findByRole("heading", { level: 1, name: "The Irregular Chronicle" })).toHaveAttribute("title", "The Irregular Chronicle");
    expect(screen.getByText(/ بالعربية من /)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "المزيد عن هذا العمل" }));
    const sheet = screen.getByRole("dialog");
    for (const words of ["المؤلف", "النوع", "Irregulars", "不規則"]) expect(within(sheet).getByText(words)).toBeInTheDocument();
  });

  it.each([
    ["the work is unknown", get("/api/works/w1", { error: { code: "WORK_NOT_FOUND", message: "This work is not in your library." } }, 404), "", /not in your library/i, "/shelf"],
    ["the answer names another track", get("/api/works/w1", DETAILS), "?track=t-ar", /chapters could not be loaded/i, "/works/w1"],
  ])("explains and offers to try again when %s, and a way on that does not need it", async (_, route, query, words, on) => {
    mockApi([route]);
    show({ route: `/works/w1${query}` });
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("button", { name: /try again|retry/i })).toBeInTheDocument();
    expect(within(screen.getByRole("alert")).getByRole("link")).toHaveAttribute("href", on);
    expect(screen.queryByRole("link", { name: /^continue/i })).toBeNull();
  });

  it("re-reads the work when its details are saved", async () => {
    // A deferred open lands here before the source has described the work; `work.changed` says it now has.
    const calls = mockApi([get("/api/works/w1", DETAILS)]);
    const { emit } = renderLive(<WorkScreen workId="w1" />);
    await screen.findByRole("heading", { level: 1 });
    const before = calls.filter((call) => call.url === "/api/works/w1").length;
    act(() => { emit("work.changed", { work_id: "w1" }); });
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/works/w1").length).toBe(before + 1), { timeout: 2000 });
  });

  it("keeps your tags and your mark with the work", async () => {
    const calls = mockApi([get("/api/works/w1", DETAILS), get("/api/works/w1/notes", { rating: null, body: "" }), get("/api/tags", { tags: [{ id: "g1", name: "Calm" }] }),
      get("/api/works/w1/tags", { tags: [] }), post("/api/works/w1/tags/g1", {}), { match: (url, init) => url === "/api/works/w1/notes" && init?.method === "PUT", payload: {} }]);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: /^more about this$/i }));
    await user.click(await screen.findByRole("button", { name: "Calm" }));
    expect(calls.some((call) => call.method === "POST" && call.url === "/api/works/w1/tags/g1")).toBe(true);
    await user.click(screen.getByRole("radio", { name: "9" }));
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({ rating: 9 }));
  });
});
