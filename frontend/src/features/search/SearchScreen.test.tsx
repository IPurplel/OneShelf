/** Master §6, §31, §32.7: search is local-first, streams, and is truthful about sources. */
import type { ReactElement } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Routes, Route, useNavigate } from "react-router-dom";
import { SearchScreen } from "./SearchScreen";
import { ApiError, api } from "@/api/client";
import { get, mockApi } from "@/test/http";
import { renderWithProviders as renderAt, type TestOptions } from "@/test/render";
import { setViewport } from "@/test/viewport";
import { SearchBox } from "./SearchBox";
import { setTyped } from "./typed";

type Handler = (event: { data: string }) => void;

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, Handler[]>();
  closed = false;

  constructor(readonly url: string) { FakeEventSource.last = this; }

  addEventListener(name: string, handler: Handler) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), handler]);
  }

  close() { this.closed = true; }

  emit(stage: string, payload: unknown) {
    for (const handler of this.listeners.get(stage) ?? []) handler({ data: JSON.stringify(payload) });
  }
}

const LOCAL = {
  stage: "local",
  results: [{ work_id: "w1", title: "The Irregular Chronicle", content_type: "manga", soft: false,
              availability: { en: 1 }, provenance: [{ source_id: "local", listing_key: "k", language: "en",
                                                      title: "The Irregular Chronicle", url: null }] }],
  source_status: {}, sources_total: 2, sources_done: 0, sources_failed: 0,
};

const COMPLETE = {
  ...LOCAL,
  stage: "complete",
  source_status: { mangadex: { state: "done" }, tapas: { state: "failed", category: "transport" } },
  sources_done: 1, sources_failed: 1,
};

/** Explore on a phone, where the field is on the page itself. */
const renderWithProviders = (page: ReactElement, options: TestOptions = {}) => renderAt(page, { route: "/discover", ...options });

beforeEach(() => { setViewport("mobile"); setTyped(""); FakeEventSource.last = null; vi.stubGlobal("EventSource", FakeEventSource); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Search", () => {
  it("asks why when the search is refused: this page may belong to another account by now", async () => {
    const asked = vi.spyOn(api, "get").mockRejectedValue(new ApiError(409, "PROFILE_CHANGED", "another account"));
    renderWithProviders(<SearchScreen />, { route: "/discover?q=sun" });
    act(() => FakeEventSource.last!.emit("error", {}));
    await waitFor(() => expect(asked).toHaveBeenCalledWith("/api/profiles"));
  });
  it.each(["en", "ar"] as const)("switches streamed results between grid and list without changing the search in %s", async language => {
    renderWithProviders(<SearchScreen />, { route: "/discover?q=irregular&language=AR", language });
    const source = FakeEventSource.last!;
    act(() => source.emit("local", LOCAL));
    const user = userEvent.setup();
    const list = screen.getByRole("button", { name: language === "ar" ? "قائمة" : "List" });
    await user.click(list);
    expect(list).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".workgrid")).toHaveAttribute("data-view", "list");
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    act(() => source.emit("partial", { ...LOCAL, stage: "partial" }));
    expect(document.querySelector(".workgrid")).toHaveAttribute("data-view", "list");
    expect(source.closed).toBe(false);
    expect(source.url).toContain("language=AR");
  });
  it("applies a filter without losing text being typed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />, { route: "/discover?q=sun" });
    const box = screen.getByRole("searchbox", { name: /search/i });
    await user.clear(box);
    await user.type(box, "sun{Enter}");
    await user.type(box, "moon");
    await user.click(screen.getByRole("button", { name: /^Manga$/i }));
    expect(box).toHaveValue("sunmoon");
    expect(FakeEventSource.last!.url).toContain("q=sun&");
    expect(screen.getByRole("button", { name: /^Manga$/i })).toHaveAttribute("aria-pressed", "true");
    await user.type(box, "{Enter}");
    expect(FakeEventSource.last!.url).toContain("q=sunmoon");
    expect(FakeEventSource.last!.url).toContain("category=Manga");
  });

  it("says how many sources are still to answer, not how many there are", async () => {
    renderWithProviders(<SearchScreen />, { route: "/discover?q=moon&language=AR" });
    act(() => FakeEventSource.last!.emit("local", { ...LOCAL, sources_total: 3, sources_available: 41 }));
    expect(screen.getByRole("status")).toHaveTextContent(/^Still looking in 3 sources$/);
  });

  it("explains when filters exclude every source without suggesting installation", async () => {
    renderWithProviders(<SearchScreen />, { route: "/discover?q=moon&language=AR" });
    act(() => FakeEventSource.last!.emit("complete", {
      ...LOCAL, stage: "complete", results: [], sources_total: 0, sources_available: 41,
    }));
    expect(screen.getByRole("heading", { name: "No source fits these filters" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /add a source/i })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Search without filters" }));
    expect(FakeEventSource.last!.url).toBe("/api/search?q=moon");
  });

  it("turns typed category and language scopes into URL parameters and filters that can be taken off", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), "category:manga lang:ar moon{Enter}");
    expect(FakeEventSource.last!.url).toContain("q=moon");
    expect(FakeEventSource.last!.url).toContain("category=Manga");
    expect(FakeEventSource.last!.url).toContain("language=AR");
    expect(screen.getByRole("searchbox")).toHaveValue("moon");
    expect(screen.getByRole("button", { name: "Arabic" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Manga", pressed: true }));
    expect(FakeEventSource.last!.url).not.toContain("category=");
    expect(FakeEventSource.last!.url).toContain("language=AR");
  });

  it("retries a failed source inside the active scope", async () => {
    const user = userEvent.setup();
    const retry = vi.spyOn(api, "post").mockResolvedValue(COMPLETE);
    renderWithProviders(<SearchScreen />, { route: "/discover?q=moon&category=Manga&language=AR" });
    act(() => FakeEventSource.last!.emit("complete", COMPLETE));
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    expect(retry).toHaveBeenCalledWith("/api/search/retry", {
      query: "moon", source_id: "tapas", categories: ["Manga"], languages: ["AR"],
    });
  });

  it("accepts Arabic and academic scope aliases", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), "مانجا academic:books كتاب{Enter}");
    expect(FakeEventSource.last!.url).toContain("category=Manga");
    expect(FakeEventSource.last!.url).toContain("category=Academic+books");
    expect(FakeEventSource.last!.url).toContain("q=%D9%83%D8%AA%D8%A7%D8%A8");
  });

  it("looks for the name of a kind when it is all that was written", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), "كتب{Enter}");
    expect(new URLSearchParams(FakeEventSource.last!.url.split("?")[1]).get("q")).toBe("كتب");
    expect(FakeEventSource.last!.url).not.toContain("category=");
  });

  it("accepts a quoted multiword category", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), 'category:"Academic books" thesis{Enter}');
    expect(FakeEventSource.last!.url).toContain("category=Academic+books");
    expect(FakeEventSource.last!.url).toContain("q=thesis");
  });

  it("distinguishes zero usable sources from no matching results", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "missing{Enter}");
    act(() => FakeEventSource.last!.emit("complete", {
      stage: "complete", results: [], source_status: {}, sources_total: 0, sources_done: 0, sources_failed: 0,
    }));
    expect(screen.getByText(/no source is switched on/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /add a source/i })).toHaveAttribute("href", "/sources");
    expect(screen.queryByText(/nothing found/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 of 0/i)).not.toBeInTheDocument();
  });

  it("keeps local matches while explaining that no external sources were searched", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "irregular{Enter}");
    act(() => FakeEventSource.last!.emit("complete", {
      ...LOCAL, stage: "complete", sources_total: 0, sources_done: 0,
    }));
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(screen.getByText(/no source is switched on/i)).toBeInTheDocument();
  });
  it("shows what the library already knows before any source answers", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "irregular{Enter}");

    FakeEventSource.last!.emit("local", LOCAL);
    expect(await screen.findByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(FakeEventSource.last!.url).toContain("q=irregular");
  });

  it("says which sources are still working and which failed, without hiding results", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "irregular{Enter}");

    FakeEventSource.last!.emit("local", LOCAL);
    await screen.findByText("The Irregular Chronicle");
    expect(screen.getByRole("status")).toHaveTextContent(/still looking in 2 sources/i);

    FakeEventSource.last!.emit("complete", COMPLETE);
    const line = await screen.findByText(/^.?tapas.? did not answer$/);
    expect(screen.getByRole("status")).toHaveTextContent("1 result");
    // After the works, never above them.
    expect(screen.getByText("The Irregular Chronicle").compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole("button", { name: /^try again$/i })).toBeInTheDocument();
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
  });

  it("closes the stream when the search changes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    const box = screen.getByRole("searchbox", { name: /search/i });
    await user.type(box, "one{Enter}");
    const first = FakeEventSource.last!;
    await user.clear(box);
    await user.type(box, "two{Enter}");
    expect(first.closed).toBe(true);
  });

  it("shows what the sources have until something is asked for", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen><p>Latest from the sources</p></SearchScreen>);
    expect(screen.getByText("Latest from the sources")).toBeInTheDocument();
    expect(FakeEventSource.last).toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "moon{Enter}");
    expect(screen.queryByText("Latest from the sources")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("Latest from the sources")).toBeInTheDocument();
  });

  it("shows what the shelf has while the words are being written, and asks the sources only when told to", async () => {
    const entry = { work_id: "w7", title: "Moon Library", added_at: "", is_favorite: false, is_pinned: false, completed_at: null,
      releases_since_completion: 0, last_read_at: null, read_fraction: 0.5, total_bytes: 0 };
    mockApi([{ match: (url) => url.startsWith("/api/shelf?"), payload: { view: "search", entries: [entry] } }, get("/api/sources", { sources: [] })]);
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen><p>Latest from the sources</p></SearchScreen>);
    await user.type(screen.getByRole("searchbox"), "moon");
    expect(await screen.findByRole("link", { name: "Moon Library" })).toHaveAttribute("href", "/works/w7");
    expect(screen.queryByText("Latest from the sources")).toBeNull();
    expect(FakeEventSource.last).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Look for .*moon.* in the sources$/ }));
    expect(FakeEventSource.last!.url).toContain("q=moon");
  });

  it("is found in the bar on a desk, and nowhere else on the page", async () => {
    setViewport("desktop");
    const user = userEvent.setup();
    renderWithProviders(<><SearchBox /><SearchScreen /></>, { route: "/discover?q=sun&language=AR" });
    const box = screen.getByRole("searchbox");
    expect(box).toHaveValue("sun");
    await user.clear(box);
    await user.type(box, "moon{Enter}");
    expect(FakeEventSource.last!.url).toBe("/api/search?q=moon&language=AR");      // the filters stay
  });

  it("shows what a result is and in which language rather than a fake score", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox", { name: /search/i }), "irregular{Enter}");
    FakeEventSource.last!.emit("local", LOCAL);

    const card = (await screen.findByText("The Irregular Chronicle")).closest(".workcard");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText("Manga in English")).toBeInTheDocument();
    expect(screen.queryByText(/%|score|rank/i)).not.toBeInTheDocument();
  });
});

async function startSearch(stage = "complete") {
  const user = userEvent.setup();
  renderWithProviders(<SearchScreen />);
  const box = screen.getByRole("searchbox");
  await user.type(box, "one{Enter}");
  act(() => FakeEventSource.last!.emit(stage, COMPLETE));
  return { user, box };
}

describe("Search regressions", () => {
  it("asks only the sources that failed again", async () => {
    const retry = vi.spyOn(api, "post").mockResolvedValue(COMPLETE);
    const { user } = await startSearch("partial");
    act(() => FakeEventSource.last!.emit("partial", { ...COMPLETE, source_status: {
      working: { state: "pending" }, cached: { state: "cached" }, done: { state: "done", complete: true },
      failed: { state: "failed", category: "transport" },
    } }));
    expect(screen.getByText(/^.?failed.? did not answer$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry.mock.calls.map(([, body]) => (body as { source_id: string }).source_id)).toEqual(["failed"]);
  });

  it("says why each source failed when asked, one line per reason", async () => {
    const { user } = await startSearch("partial");
    act(() => FakeEventSource.last!.emit("partial", { ...COMPLETE, source_status: {
      noor: { state: "failed", category: "transport" }, other: { state: "failed", category: "transport" },
      standard: { state: "failed", category: "access_refused" }, odd: { state: "failed", category: "parser_failure" },
    } }));
    expect(screen.getByText("4 sources did not answer")).toBeInTheDocument();
    const details = screen.getByRole("button", { name: "Details" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".silent__reasons")).not.toBeVisible();
    await user.click(details);
    expect(document.querySelector(".silent__reasons")).toBeVisible();
    const lines = [...document.querySelectorAll(".silent__reasons li")].map(line => line.textContent!.replace(/[\u2068\u2069]/g, ""));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^noor and other: the connection failed.*your network may block it/);
    expect(lines[1]).toMatch(/^standard: the site refused the request/);
    expect(lines[2]).toMatch(/^odd: OneShelf couldn't read the answer/);
    expect(document.querySelector(".silent__reasons")?.textContent).not.toMatch(/transport|access_refused|parser_failure/);
  });

  it("clears results and status on empty submission, and ignores late stream events", async () => {
    const { user, box } = await startSearch();
    const old = FakeEventSource.last!;
    await user.clear(box);
    await user.type(box, " {Enter}");
    expect(old.closed).toBe(true);
    act(() => old.emit("complete", COMPLETE));
    expect(screen.queryByText("The Irregular Chronicle")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /try/i })).not.toBeInTheDocument();
  });

  it.each([false, true])("ignores a stale retry after changing away and back (rejection=%s)", async reject => {
    let resolve!: (value: typeof COMPLETE) => void;
    let fail!: (reason: Error) => void;
    vi.spyOn(api, "post").mockImplementation(() => new Promise((yes, no) => { resolve = yes; fail = no; }));
    const { user, box } = await startSearch();
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    await user.clear(box);
    await user.type(box, "two{Enter}");
    await user.clear(box);
    await user.type(box, "one{Enter}");
    await act(async () => { if (reject) fail(new Error("Old failure")); else resolve(COMPLETE); });
    expect(screen.queryByText("The Irregular Chronicle")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports retry errors while keeping useful results and permits another retry", async () => {
    vi.spyOn(api, "post").mockRejectedValueOnce(new ApiError(503, "OFFLINE", "Source unavailable"))
      .mockResolvedValueOnce({ ...COMPLETE, source_status: { tapas: { state: "done" } }, sources_failed: 0 });
    const { user } = await startSearch();
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Source unavailable/);
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^try again$/i })).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});


describe("Search navigation and transport failures", () => {
  it("starts from a bookmarked query", () => {
    renderWithProviders(<SearchScreen />, { route: "/discover?q=irregular" });
    expect(screen.getByRole("searchbox")).toHaveValue("irregular");
    expect(FakeEventSource.last!.url).toContain("q=irregular");
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
  });

  it("restores a submitted search after opening a result and going back", async () => {
    function Work() { const navigate = useNavigate(); return <button onClick={() => navigate(-1)}>Back</button>; }
    const user = userEvent.setup();
    renderWithProviders(<Routes><Route path="/discover" element={<SearchScreen />} />
      <Route path="/works/:id" element={<Work />} /></Routes>, { route: "/discover" });
    await user.type(screen.getByRole("searchbox"), "irregular{Enter}");
    act(() => FakeEventSource.last!.emit("complete", COMPLETE));
    await user.click(screen.getByRole("link", { name: /Irregular Chronicle/i }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("searchbox")).toHaveValue("irregular");
    act(() => FakeEventSource.last!.emit("complete", COMPLETE));
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
  });

  it.each([false, true])("shows a stream failure and retries without discarding received results (partial=%s)", async partial => {
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), "irregular{Enter}");
    const failed = FakeEventSource.last!;
    if (partial) act(() => failed.emit("local", LOCAL));
    act(() => failed.emit("error", {}));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(failed.closed).toBe(true);
    if (partial) expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    expect(FakeEventSource.last).not.toBe(failed);
    if (partial) expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    act(() => FakeEventSource.last!.emit("complete", COMPLETE));
    expect(screen.getByText("The Irregular Chronicle")).toBeInTheDocument();
  });

  it("reruns the same query on explicit submission", async () => {
    const { user, box } = await startSearch();
    const first = FakeEventSource.last;
    await user.type(box, "{Enter}");
    expect(FakeEventSource.last).not.toBe(first);
  });
});


describe("Source links in Search", () => {
  const url = "https://www.noor-book.com/en/ebook-white-nights-pdf";
  it("previews a pasted link without sending it to text search", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue({ result: LOCAL.results[0] });
    const user = userEvent.setup();
    renderWithProviders(<SearchScreen />);
    await user.type(screen.getByRole("searchbox"), `${url}{Enter}`);
    expect(await screen.findByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/resolve-url", { url });
    expect(FakeEventSource.last).toBeNull();
    expect(screen.queryByText(/source|1 result/i)).not.toBeInTheDocument();
  });

  it("shows a link failure and can retry the same link", async () => {
    const post = vi.spyOn(api, "post")
      .mockRejectedValueOnce(new ApiError(422, "UNSUPPORTED_URL", "Enable the matching source first."))
      .mockResolvedValueOnce({ result: LOCAL.results[0] });
    renderWithProviders(<SearchScreen />, { route: `/discover?q=${encodeURIComponent(url)}` });
    expect(await screen.findByRole("alert")).toHaveTextContent("Enable the matching source first.");
    expect(screen.queryByText(/nothing found/i)).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("The Irregular Chronicle")).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("ignores a late link preview after submitting a text query", async () => {
    let resolve!: (value: unknown) => void;
    vi.spyOn(api, "post").mockReturnValue(new Promise(done => { resolve = done; }));
    renderWithProviders(<SearchScreen />, { route: `/discover?q=${encodeURIComponent(url)}` });
    const user = userEvent.setup();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "moon{Enter}");
    expect(FakeEventSource.last!.url).toContain("q=moon");
    await act(async () => resolve({ result: LOCAL.results[0] }));
    expect(screen.queryByText("The Irregular Chronicle")).not.toBeInTheDocument();
  });
});
