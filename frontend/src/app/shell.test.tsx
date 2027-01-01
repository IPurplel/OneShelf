/** The frame around every page: the bar, the tabs under the thumb, your account, where Back leads, and the old addresses. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connection } from "@/api/connection";
import { navigate, renderApp } from "@/test/render";
import { get, mockApi } from "@/test/http";
import { setViewport } from "@/test/viewport";

const BATCH = { state: "active", pending: 0, completed: 0, failed: 0, canceled: 0, skipped: 0, counts: {} };
const primary = () => screen.findByRole("navigation", { name: /primary/i });
const texts = (elements: HTMLElement[]) => elements.map((each) => each.textContent?.trim());

// A search reads its answer as a stream, which jsdom does not have; here it only has to open.
beforeEach(() => vi.stubGlobal("EventSource", class { addEventListener() {} close() {} }));
afterEach(() => { vi.unstubAllGlobals(); act(() => connection.answered()); });

describe("the top bar", () => {
  it("leads to the three places about works, and keeps everything else behind your account", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(texts(within(await primary()).getAllByRole("link"))).toEqual(["Home", "Explore", "Shelf"]);

    const yours = screen.getByRole("button", { name: /your account/i });
    expect(yours).toHaveAttribute("aria-expanded", "false");
    await user.click(yours);
    expect(yours).toHaveAttribute("aria-expanded", "true");
    expect(texts(within(screen.getByRole("menu")).getAllByRole("menuitem")))
      .toEqual(["Account", "Statistics", "History", "Quotes", "Downloads", "Settings", "Sources", "العربية"]);
    await user.click(screen.getByRole("menuitem", { name: "Statistics" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "Statistics" })).toBeInTheDocument();
  });

  it("offers nobody else's account while there is only one", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: /your account/i }));
    expect(screen.queryByRole("menuitem", { name: /switch account/i })).not.toBeInTheDocument();
  });

  it("marks the current place, also from a page behind it", async () => {
    mockApi([get("/api/collections/c1", { id: "c1", name: "Summer", works: [] })]);
    renderApp({ route: "/shelves/c1" });
    expect(within(await primary()).getByRole("link", { name: "Shelf" })).toHaveAttribute("aria-current", "page");
    expect(within(await primary()).getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
  });

  it("searches from anywhere, and `/` goes to the field", async () => {
    const user = userEvent.setup();
    renderApp();
    const field = await screen.findByRole("searchbox");
    await user.keyboard("/");
    expect(field).toHaveFocus();
    await user.keyboard("dune / part two{Enter}");                // a slash inside the field is a letter
    expect(await screen.findByRole("heading", { level: 1, name: /search|explore/i })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("dune / part two");
  });

  it("says how many downloads are on their way, and nothing when none are", async () => {
    // A download started from Search used to vanish from view; the count says where it went (2026-11-09).
    mockApi([get("/api/downloads", { batches: [
      { ...BATCH, batch_id: "b1", pending: 2, completed: 1 }, { ...BATCH, batch_id: "b2", state: "paused", pending: 1 },
      { ...BATCH, batch_id: "b3", state: "completed", completed: 4 }] })]);
    const first = renderApp();
    const link = await screen.findByRole("link", { name: /3 downloads on their way/i });
    expect(link).toHaveAttribute("href", "/downloads");
    expect(link).toHaveTextContent("3");
    first.unmount();

    const calls = mockApi([get("/api/downloads", { batches: [{ ...BATCH, batch_id: "b3", state: "completed", completed: 4 }] })]);
    renderApp();
    await waitFor(() => expect(calls.some((call) => call.url.startsWith("/api/downloads"))).toBe(true));
    await act(async () => { await Promise.resolve(); });
    expect(within(screen.getByRole("banner")).queryByRole("link", { name: /download/i })).not.toBeInTheDocument();
  });

  it("has one bell, whose name says when something needs attention", async () => {
    const first = renderApp({ notifications: { unseen: 3, attention: 0 } });
    expect(within(await screen.findByRole("banner")).getByRole("button", { name: /notifications.*3/i })).toHaveTextContent("3");
    first.unmount();
    renderApp({ notifications: { unseen: 3, attention: 2 } });
    const bell = within(await screen.findByRole("banner")).getByRole("button", { name: /2.*attention/i });
    await userEvent.setup().click(bell);
    expect(await screen.findByRole("dialog", { name: "Notifications" })).toBeInTheDocument();
  });

  it("switches language and direction together from the account menu", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(document.documentElement).toHaveAttribute("dir", "ltr");
    await user.click(await screen.findByRole("button", { name: /your account/i }));
    // Written in the language it leads to, and marked as that language.
    expect(screen.getByText("العربية")).toHaveAttribute("lang", "ar");
    await user.click(screen.getByRole("menuitem", { name: "العربية" }));
    expect(document.documentElement).toHaveAttribute("dir", "rtl");
    expect(document.documentElement).toHaveAttribute("lang", "ar");
    expect(await screen.findByRole("link", { name: "الرئيسية" })).toBeInTheDocument();
  });
});

describe("on a phone", () => {
  it("has four places under the thumb and no second navigation", async () => {
    setViewport("mobile");
    renderApp();
    expect(texts(within(await primary()).getAllByRole("link"))).toEqual(["Home", "Explore", "Shelf", "Account"]);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Search" })).toHaveAttribute("href", "/discover");
  });

  it.each(["/me", "/downloads", "/sources", "/settings/storage", "/stats"])("lights Account on %s", async (route) => {
    setViewport("mobile");
    renderApp({ route });
    expect(within(await primary()).getByRole("link", { name: "Account" })).toHaveAttribute("aria-current", "page");
  });

  it("reaches every page behind your account from one list", async () => {
    setViewport("mobile");
    const user = userEvent.setup();
    renderApp({ route: "/me" });
    const main = screen.getByRole("main");
    expect(texts(await within(main).findAllByRole("link"))).toEqual(["Statistics", "History", "Quotes", "Downloads", "Settings", "Sources"]);
    await user.click(within(main).getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  });

  it("opens the notices and gives the focus back to the bell", async () => {
    setViewport("mobile");
    const user = userEvent.setup();
    renderApp();
    const bell = await screen.findByRole("button", { name: "Notifications" });
    await user.click(bell);
    expect(screen.getByRole("dialog", { name: "Notifications" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });
});

describe("addresses", () => {
  it.each([["/search?q=dune", "dune"], ["/discover?q=dune", "dune"]])("keeps %s working, with what was asked", async (route, asked) => {
    renderApp({ route });
    expect(await screen.findByRole("searchbox")).toHaveValue(asked);
    expect(within(await primary()).getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "page");
  });

  it("opens new chapters as a view of the shelf for /following", async () => {
    mockApi([get("/api/follows", { follows: [] })]);
    renderApp({ route: "/following" });
    expect(await screen.findByText("You are not following anything yet")).toBeInTheDocument();
    expect(within(await primary()).getByRole("link", { name: "Shelf" })).toHaveAttribute("aria-current", "page");
  });

  it("says so where there is no page, with the way home", async () => {
    renderApp({ route: "/no/such/page" });
    expect(await screen.findByRole("heading", { level: 1, name: "There is no page here" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });
});

describe("the browser's tab", () => {
  it("names the place, then what the page is about, and the place again after leaving", async () => {
    mockApi([get("/api/collections/c1", { id: "c1", name: "Summer", works: [] }), get("/api/shelf", { view: "all", entries: [] })]);
    const user = userEvent.setup();
    renderApp({ route: "/shelves/c1" });
    expect(document.title).toBe("Shelf | OneShelf");
    await waitFor(() => expect(document.title).toBe("Summer | OneShelf"));
    await user.click(within(screen.getByRole("main")).getByRole("link", { name: /back|shelf/i }));
    await waitFor(() => expect(document.title).toBe("Shelf | OneShelf"));
  });
});

describe("Back", () => {
  const scrollTo = (top: number) => { Object.defineProperty(window, "scrollY", { value: top, configurable: true }); fireEvent.scroll(window); };

  it("returns to the place on the page it was left at, and a new page starts at its top", async () => {
    const went: number[] = [];
    vi.stubGlobal("scrollTo", (options: ScrollToOptions) => went.push(options.top ?? 0));
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 5000, configurable: true });
    const user = userEvent.setup();
    renderApp({ route: "/me" });
    scrollTo(640);
    await user.click(within(screen.getByRole("main")).getByRole("link", { name: "Statistics" }));
    expect(went.at(-1)).toBe(0);
    scrollTo(0);
    act(() => navigate(-1));
    expect(went.at(-1)).toBe(640);
  });
});

describe("without a connection", () => {
  it("says so above the page that is still there, and takes it back when OneShelf answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    renderApp({ route: "/me" });
    expect(await screen.findByText(/no connection to oneshelf/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    act(() => connection.answered());
    expect(screen.queryByText(/no connection to oneshelf/i)).not.toBeInTheDocument();
  });
});
