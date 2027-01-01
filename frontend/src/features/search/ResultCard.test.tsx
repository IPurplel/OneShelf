/**
 * Opening a search result (found on the real UI, 2026-09-21): a live result that has no Work yet used to
 * render as a plain span — seen, never opened. Now every result is a link or a button. Opening binds exactly
 * the listing the person chose; when a result was grouped from several sources, they choose which.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";
import { get, mockApi, post } from "@/test/http";

type Handler = (event: { data: string }) => void;

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, Handler[]>();
  constructor(readonly url: string) { if (url.includes("/api/search")) FakeEventSource.last = this; }
  addEventListener(name: string, handler: Handler) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), handler]);
  }
  close() {}
  emit(stage: string, payload: unknown) {
    for (const handler of this.listeners.get(stage) ?? []) handler({ data: JSON.stringify(payload) });
  }
}

const COVER = "/api/covers?source=oneshelf.3asq&url=https%3A%2F%2F3asq.online%2Fc.jpg";
const P_AR = { source_id: "oneshelf.3asq", listing_key: "one-piece", language: "ar", title: "ون بيس",
               url: "https://3asq.online/manga/one-piece/", cover_url: COVER };
const P_EN = { source_id: "oneshelf.mangadex", listing_key: "a1c7", language: "en", title: "One Piece",
               url: null, cover_url: null };

const result = (over: Record<string, unknown>) => ({
  work_id: null, title: "One Piece", content_type: "manga", soft: true, availability: { ar: 1 },
  provenance: [P_AR], cover_url: COVER, ...over,
});

const update = (...results: unknown[]) => ({ stage: "complete", results, source_status: {}, sources_total: 1,
                                            sources_done: 1, sources_failed: 0 });

const DETAILS = {
  work: { id: "w9", title: "One Piece", original_title: null, creator: null, description: null,
          content_type: "manga", content_type_source: "source", aliases: [] },
  shelf: { on_shelf: false, favorite: false, pinned: false, completed: false },
  follow: { following: false, preferred_source_id: null, track_id: null, language: null, last_successful_at: null },
  tracks: [{ id: "t9", source_id: "oneshelf.3asq", language: "ar", kind: "source", availability: "available",
             unit_count: 1 }],
  selected_track_id: "t9",
  units: [{ id: "u9", title: "الفصل 1", number: "1", unit_type: "chapter", volume: null, order: 1,
            release_date: null, availability: "available", url: null, downloaded: false, formats: [],
            read_state: "unread", fraction: 0, read_at: null }],
  continue_unit_id: "u9",
  cover_url: COVER,
};

beforeEach(() => vi.stubGlobal("EventSource", FakeEventSource));
afterEach(() => vi.unstubAllGlobals());

async function searchFor(results: unknown[]) {
  const user = userEvent.setup();
  await user.type(await screen.findByRole("searchbox"), "one piece{Enter}");
  FakeEventSource.last!.emit("complete", update(...results));
  return user;
}

const opened = { listing_id: "l9", work_id: "w9", track_id: "t9", details: "pending", catalog: "deferred" };

describe("Opening a search result", () => {
  it("opens a live listing on its existing Work and selected source track", async () => {
    const calls = mockApi([post("/api/listings/open", { ...opened, work_id: "w1" }),
      get("/api/works/w1", { ...DETAILS, work: { ...DETAILS.work, id: "w1" } })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ work_id: "w1", soft: false })]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    expect(calls.find(c => c.url === "/api/listings/open")?.body).toMatchObject({
      source_id: P_AR.source_id, listing_key: P_AR.listing_key, work_id: "w1",
    });
    expect(await screen.findByRole("heading", { level: 1, name: "One Piece" })).toBeInTheDocument();
    expect(calls.some(c => c.url === "/api/works/w1?track_id=t9")).toBe(true);
  });

  it("keeps a local-only result linked to its existing Work", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({ work_id: "w1", soft: false, provenance: [] })]);
    expect(await screen.findByRole("link", { name: /one piece/i })).toHaveAttribute("href", "/works/w1");
  });

  it("says which results are on your shelf already, and their ledge how far you are", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({ work_id: "w1", on_shelf: true, read_fraction: 0.54 }),
                     result({ title: "Two Piece", work_id: "w2", on_shelf: true, read_fraction: 0 }), result({ title: "Three Piece" })]);
    const line = (name: string) => screen.getByRole("button", { name }).closest("article")!.querySelector(".workcard__line")!.textContent;
    await screen.findByRole("button", { name: "One Piece" });
    expect(line("One Piece")).toBe("On your shelf");
    expect(screen.getByRole("button", { name: "One Piece" }).closest("article")!.querySelector(".ledge__read")).toHaveStyle({ "--read": "0.54" });
    expect(line("Two Piece")).toBe("On your shelf");
    expect(line("Three Piece")).not.toContain("On your shelf");
  });

  it("makes a result without a Work a real button, and opens exactly its listing", async () => {
    const calls = mockApi([post("/api/listings/open", opened), get("/api/works/w9", DETAILS)]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({})]);
    const button = await screen.findByRole("button", { name: "One Piece" });
    await user.click(button);
    const body = calls.find((c) => c.url === "/api/listings/open")?.body;
    expect(body).toEqual({ source_id: "oneshelf.3asq", listing_key: "one-piece", title: "ون بيس",
                           url: "https://3asq.online/manga/one-piece/", language: "ar", content_type: "manga",
                           cover_url: COVER, defer: true });
    expect(await screen.findByRole("heading", { level: 1, name: "One Piece" })).toBeInTheDocument();
    expect(calls.some((c) => c.url === "/api/works/w9?track_id=t9")).toBe(true);
    expect(screen.getByRole("link", { name: "Start chapter 1" })).toBeInTheDocument();
  });

  it("lands on the Work at once and asks for its chapters there, once", async () => {
    // Opening used to wait for the source's chapter list before leaving the results (13 s on 3asq,
    // measured 2026-11-09). Now the Work appears as soon as the listing is bound, and asks for its chapters.
    const empty = { ...DETAILS, units: [], continue_unit_id: null,
      tracks: [{ ...DETAILS.tracks[0], unit_count: 0 }] };
    const calls = mockApi([
      post("/api/listings/open", opened),
      get("/api/works/w9", empty),
      post("/api/tracks/t9/catalog/refresh", { track_id: "t9", state: "incomplete", unit_count: 0,
        reason: "server_error" }),
    ]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({})]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    expect(await screen.findByRole("heading", { level: 1, name: "One Piece" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(/stopped before sending every chapter/i);
    expect(calls.filter(c => c.url === "/api/tracks/t9/catalog/refresh")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(calls.filter(c => c.url === "/api/tracks/t9/catalog/refresh")).toHaveLength(2);
  });

  it("opens with the keyboard as well", async () => {
    const calls = mockApi([post("/api/listings/open", opened), get("/api/works/w9", DETAILS)]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({})]);
    (await screen.findByRole("button", { name: "One Piece" })).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "One Piece" })).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/listings/open")).toHaveLength(1);
  });

  it("asks which source to open when a result was grouped from several, and binds only that one", async () => {
    const calls = mockApi([post("/api/listings/open", opened), get("/api/works/w9", DETAILS),
                           get("/api/sources", { sources: [
                             { id: "oneshelf.3asq", name: "3asq (Al-Aasheq)" }, { id: "oneshelf.mangadex", name: "MangaDex" }] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ availability: { ar: 1, en: 1 }, provenance: [P_AR, P_EN] })]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    expect(calls.some((c) => c.url === "/api/listings/open")).toBe(false);          // nothing bound yet
    const chooser = await screen.findByRole("dialog", { name: /one piece/i });
    const options = within(chooser).getAllByRole("button", { name: /Arabic|English/ });
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/3asq.*Arabic/), expect.stringMatching(/MangaDex.*English/)]);
    await user.click(within(chooser).getByRole("button", { name: /mangadex/i }));
    const opens = calls.filter((c) => c.url === "/api/listings/open");
    expect(opens).toHaveLength(1);
    expect(opens[0]!.body).toMatchObject({ source_id: "oneshelf.mangadex", listing_key: "a1c7", language: "en" });
  });

  it("lets readers choose a translation of the same listing without defaulting to the original language", async () => {
    const calls = mockApi([post("/api/listings/open", opened), get("/api/works/w9", DETAILS),
      get("/api/sources", { sources: [{ id: "oneshelf.mangadex", name: "MangaDex" }] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ availability: { en: 1, ar: 1 },
      provenance: [P_EN, { ...P_EN, language: "ar" }] })]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    expect(calls.some((c) => c.url === "/api/listings/open")).toBe(false);
    const chooser = await screen.findByRole("dialog", { name: /one piece/i });
    expect(within(chooser).getByRole("button", { name: /English/i })).toBeInTheDocument();
    await user.click(within(chooser).getByRole("button", { name: /Arabic/i }));
    expect(calls.find((c) => c.url === "/api/listings/open")?.body).toMatchObject({
      source_id: P_EN.source_id, listing_key: P_EN.listing_key, language: "ar",
    });
  });

  it("downloads a result from its menu, without opening it", async () => {
    // A found novel could only be kept by opening it and finding its chapters (asked for 2026-11-09).
    const calls = mockApi([post("/api/listings/download",
      { listing_id: "l9", work_id: "w9", track_id: "t9", queued: 3, batch_ids: ["b1"] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ provenance: [{ ...P_AR, downloadable: true }] })]);
    await user.click(await screen.findByRole("button", { name: "More for One Piece" }));
    await user.click(await screen.findByRole("menuitem", { name: "Download" }));
    expect(calls.find((c) => c.url === "/api/listings/download")?.body).toMatchObject({
      source_id: P_AR.source_id, listing_key: P_AR.listing_key, language: "ar",
    });
    expect(calls.some((c) => c.url === "/api/listings/open")).toBe(false);      // still on the results
    expect(await screen.findByText(/3 .*downloads/i)).toBeInTheDocument();
  });

  it("offers no download for a source that can only be read online", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({ provenance: [{ ...P_AR, downloadable: false }] })]);
    await screen.findByRole("button", { name: "One Piece" });
    expect(screen.queryByRole("button", { name: /^more for/i })).toBeNull();
  });

  it("asks which source to download from when several can", async () => {
    const calls = mockApi([post("/api/listings/download",
      { listing_id: "l9", work_id: "w9", track_id: "t9", queued: 1, batch_ids: ["b1"] }),
      get("/api/sources", { sources: [{ id: "oneshelf.3asq", name: "3asq (Al-Aasheq)" },
                                      { id: "oneshelf.mangadex", name: "MangaDex" }] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ availability: { ar: 1, en: 1 },
      provenance: [{ ...P_AR, downloadable: true }, { ...P_EN, downloadable: true }] })]);
    await user.click(await screen.findByRole("button", { name: "More for One Piece" }));
    await user.click(await screen.findByRole("menuitem", { name: "Download" }));
    const chooser = await screen.findByRole("dialog", { name: /^download .*one piece/i });
    await user.click(within(chooser).getByRole("button", { name: /mangadex/i }));
    expect(calls.filter((c) => c.url === "/api/listings/download")).toHaveLength(1);
    expect(calls.find((c) => c.url === "/api/listings/download")?.body).toMatchObject({ source_id: "oneshelf.mangadex" });
  });

  it("tells apart several listings from the same source by their own titles", async () => {
    const a = { ...P_EN, listing_key: "84", title: "Frankenstein; Or, The Modern Prometheus" };
    const b = { ...P_EN, listing_key: "41445", title: "Frankenstein (1831 edition)" };
    mockApi([get("/api/sources", { sources: [{ id: "oneshelf.mangadex", name: "MangaDex" }] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ provenance: [a, b], availability: { en: 2 } })]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    const chooser = await screen.findByRole("dialog", { name: /one piece/i });
    expect(within(chooser).getByRole("button", { name: /modern prometheus/i })).toBeInTheDocument();
    expect(within(chooser).getByRole("button", { name: /1831 edition/i })).toBeInTheDocument();
  });

  it("names each edition by its own id when two from one source share a title exactly", async () => {
    const a = { ...P_EN, listing_key: "84", title: "Frankenstein" };
    const b = { ...P_EN, listing_key: "41445", title: "Frankenstein" };
    mockApi([get("/api/sources", { sources: [] })]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({ provenance: [a, b], availability: { en: 2 } })]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    const chooser = await screen.findByRole("dialog", { name: /one piece/i });
    expect(within(chooser).getByRole("button", { name: /#84$/ })).toBeInTheDocument();
    expect(within(chooser).getByRole("button", { name: /#41445$/ })).toBeInTheDocument();
  });

  it("says why a result could not be opened, and keeps the result", async () => {
    mockApi([post("/api/listings/open", { error: { code: "SOURCE_UNAVAILABLE", message: "The source is disabled." } }, 409)]);
    renderApp({ route: "/search" });
    const user = await searchFor([result({})]);
    await user.click(await screen.findByRole("button", { name: "One Piece" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/disabled or not installed/i);
    expect(screen.getByRole("button", { name: "One Piece" })).toBeInTheDocument();
  });
});

describe("Covers", () => {
  it("shows the result's cover, from this library's own address", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({})]);
    const card = (await screen.findByRole("button", { name: "One Piece" })).closest("article")!;
    await waitFor(() => expect(card.querySelector("img")).toHaveAttribute("src", COVER));
  });

  it("shows the placeholder when there is no cover", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({ cover_url: null })]);
    const card = (await screen.findByRole("button", { name: "One Piece" })).closest("article")!;
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector(".cover-placeholder")).toHaveAttribute("data-title", "One Piece");
  });

  it("falls back to the placeholder when the cover cannot be loaded, and stays openable", async () => {
    mockApi([]);
    renderApp({ route: "/search" });
    await searchFor([result({})]);
    const card = (await screen.findByRole("button", { name: "One Piece" })).closest("article")!;
    await waitFor(() => expect(card.querySelector("img")).toHaveAttribute("src", COVER));
    fireEvent.error(card.querySelector("img")!);
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector(".cover-placeholder")).toHaveAttribute("data-title", "One Piece");
    expect(screen.getByRole("button", { name: "One Piece" })).toBeEnabled();
  });
});
