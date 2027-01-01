/** Master §22, §32.9: the shelf is the library's own, answers at once, and is honest when there is nothing on it. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShelfEntry } from "@/api/types";
import * as accounts from "@/app/accounts";
import { Toasts } from "@/components/Toast";
import type { Follow } from "@/features/following/follows";
import { personal } from "@/lib/storage";
import { del, get, mockApi, post, type Route } from "@/test/http";
import { renderWithProviders, type TestOptions } from "@/test/render";
import { ShelfScreen } from "./ShelfScreen";

const MB = 1024 * 1024;
const ENTRY: ShelfEntry = {
  work_id: "w1", title: "The Irregular Chronicle", added_at: "2026-09-18T10:00:00+00:00", is_favorite: false, is_pinned: false,
  completed_at: null, releases_since_completion: 0, last_read_at: null, read_fraction: 0, total_bytes: 0, downloaded_units: 0, new_chapters: 0, tag_ids: [],
};
const READ = { last_read_at: "2026-12-01T10:00:00+00:00", read_fraction: 0.4 };
const SHELF: ShelfEntry[] = [
  { ...ENTRY, ...READ, place: { unit_id: "u17", track_id: "t1", unit_type: "chapter", number: "17", title: null, volume: null, page: 8, pages: 20 } },
  { ...ENTRY, work_id: "w2", title: "Zebra Tales", new_chapters: 3, newest_chapter_at: new Date().toISOString(), is_pinned: true },
  { ...ENTRY, work_id: "w3", title: "Paged Archive", ...READ, read_fraction: 1, total_bytes: 5 * MB, downloaded_units: 2, tag_ids: ["t1"] },
  { ...ENTRY, work_id: "w4", title: "مدرسة الأبطال", total_bytes: MB, downloaded_units: 1 },
];
const FOLLOW: Follow = { work_id: "w2", work_title: "Zebra Tales", track_id: "t2", source_id: "mangadex", source_name: "MangaDex", language: "en", state: "new_releases",
  last_attempted_at: null, last_successful_at: new Date().toISOString(), unseen_releases: 3 };
const TAGS = get("/api/tags", { tags: [{ id: "t1", name: "Calm", color: null, work_count: 1 }, { id: "t2", name: "Loud", color: null, work_count: 0 }] });

let address = "";
function Address() {
  const { pathname, search } = useLocation();
  address = pathname + search;
  return null;
}
/** The server's own answer to `q`: works it knows by that word. */
const named = (entries: ShelfEntry[] = []): Route => ({ match: (url) => url.startsWith("/api/shelf?q="), payload: { view: "search", entries } });
const open = (route = "/shelf", { entries = SHELF, follows = [FOLLOW], more = [] as Route[], ...options }: { entries?: ShelfEntry[]; follows?: Follow[]; more?: Route[] } & TestOptions = {}) => {
  const calls = mockApi([...more, named(), get("/api/shelf", { view: "all", entries }), get("/api/follows", { follows }), TAGS, get("/api/collections", { collections: [] })]);
  renderWithProviders(<><Address /><ShelfScreen /><Toasts /></>, { route, ...options });
  return calls;
};
const titles = () => screen.queryAllByRole("list").flatMap((list) => list.classList.contains("workgrid__list")
  ? within(list).queryAllByRole("link").map((link) => link.textContent) : []);
const tab = (name: RegExp) => screen.getByRole("tab", { name });
const choose = async (user: ReturnType<typeof userEvent.setup>, work: string, item: RegExp | string) => {
  await user.click(await screen.findByRole("button", { name: `More for ${work}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
};

beforeEach(() => window.localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the works", () => {
  it("come first, each saying where you are in it", async () => {
    open();
    const shelf = await screen.findByRole("list", { name: "All" });
    const lines = within(shelf).getAllByRole("listitem").map((item) => item.querySelector(".workcard__line")!.textContent);
    expect(lines).toEqual(["Chapter 17", "Pinned Not started", "Finished", "Not started"]);
    expect(within(shelf).getByText("3 new")).toBeInTheDocument();
    expect(within(shelf).getByRole("link", { name: "The Irregular Chronicle" })).toHaveAttribute("href", "/works/w1");
  });

  it("say the page too where a list has the room, and the view is kept", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("list", { name: "All" });
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByText("Chapter 17, page 8 of 20")).toBeInTheDocument();
    expect(personal.get("view")).toBe("list");
  });

  it("say what they take where the question is room", async () => {
    const user = userEvent.setup();
    open("/shelf?view=downloaded");
    await screen.findByText(/^2 works, .?6\.0 MB.?$/);
    expect(titles()).toEqual(["Paged Archive", "مدرسة الأبطال"]);
    expect(screen.getByText(/^.?5\.0 MB.?$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByText(/^Finished, .?5\.0 MB.?$/)).toBeInTheDocument();
  });
});

describe("the tabs", () => {
  it("say how many works each holds, and open at once without asking the library again", async () => {
    const user = userEvent.setup();
    const calls = open();
    await screen.findByRole("tab", { name: "All 4" });
    expect(screen.getAllByRole("tab").map((one) => one.textContent)).toEqual(["All4", "Reading1", "New chapters1", "Not started2", "Finished1", "My collections"]);
    const before = calls.length;
    await user.click(tab(/^Reading/));
    expect(titles()).toEqual(["The Irregular Chronicle"]);
    await user.click(tab(/^Finished/));
    expect(titles()).toEqual(["Paged Archive"]);
    expect(address).toBe("/shelf?view=completed");
    expect(calls).toHaveLength(before);
  });

  it.each(["en", "ar"] as const)("move by the arrow keys the way they lie in %s", async (language) => {
    const user = userEvent.setup();
    open("/shelf", { language });
    const tabs = within(await screen.findByRole("tablist")).getAllByRole("tab");
    tabs[0]!.focus();
    // The arrow goes where it points: the second view is to the left when the page is written from the right.
    await user.keyboard(language === "ar" ? "{ArrowLeft}" : "{ArrowRight}");
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveAttribute("tabindex", "-1");
  });

  it.each([["reading", "You are not reading anything right now"], ["saved", "Nothing is waiting to be started"], ["completed", "Nothing finished yet"]])(
    "say what belongs in %s while it is empty", async (view, words) => {
      const { [view]: entry } = { reading: ENTRY, saved: { ...ENTRY, ...READ }, completed: ENTRY } as Record<string, ShelfEntry>;
      open(`/shelf?view=${view}`, { entries: [entry!] });
      expect(await screen.findByRole("heading", { name: words })).toBeInTheDocument();
    });
});

describe("finding", () => {
  it("looks at the whole shelf with the first letter, and gives the tab back afterwards", async () => {
    const user = userEvent.setup();
    open("/shelf?view=reading");
    await screen.findByRole("link", { name: "The Irregular Chronicle" });
    const field = screen.getByRole("searchbox", { name: "Find in your shelf" });
    await user.type(field, "الابطال");                    // written without the hamza of the title
    expect(tab(/^All/)).toHaveAttribute("aria-selected", "true");
    expect(titles()).toEqual(["مدرسة الأبطال"]);
    expect(tab(/^All/)).toHaveTextContent("All1");
    await user.clear(field);
    expect(tab(/^Reading/)).toHaveAttribute("aria-selected", "true");
    expect(titles()).toEqual(["The Irregular Chronicle"]);
  });

  it("adds what the library knows by another name, and never asks a source", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf", { more: [named([SHELF[1]!])] });
    await user.type(await screen.findByRole("searchbox"), "sebra");
    expect(await screen.findByRole("link", { name: "Zebra Tales" })).toBeInTheDocument();
    expect(calls.every(({ url }) => /^\/api\/(shelf|follows|tags)/.test(url))).toBe(true);
    await waitFor(() => expect(address).toBe("/shelf?q=sebra"));
  });

  it("offers the sources when nothing here fits", async () => {
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole("searchbox"), "missing one");
    expect(await screen.findByRole("link", { name: "Look for it in the sources" })).toHaveAttribute("href", "/discover?q=missing+one");
  });

  it("is there again after Back or a reload", async () => {
    open("/shelf?q=zebra");
    await screen.findByRole("link", { name: "Zebra Tales" });
    expect(screen.getByRole("searchbox")).toHaveValue("zebra");
    expect(titles()).toEqual(["Zebra Tales"]);
  });
});

describe("sorting and filtering", () => {
  it("stand in one sheet, answer at once, and are written in the address", async () => {
    const user = userEvent.setup();
    const calls = open();
    await user.click(await screen.findByRole("button", { name: "Sort and filter" }));
    const sheet = await screen.findByRole("dialog", { name: "Sort and filter" });
    await within(sheet).findByRole("button", { name: "Calm" });
    const before = calls.length;
    await user.click(within(sheet).getByRole("radio", { name: "Title" }));
    expect(titles()).toEqual(["Paged Archive", "The Irregular Chronicle", "Zebra Tales", "مدرسة الأبطال"]);
    await user.click(within(sheet).getByRole("button", { name: "Downloaded" }));
    expect(within(sheet).getByRole("button", { name: "Show 2 works" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Calm" }));
    expect(titles()).toEqual(["Paged Archive"]);
    expect(address).toBe("/shelf?sort=title&only=downloaded&tag=t1");
    expect(calls.filter(({ url }) => !url.startsWith("/api/tags"))).toHaveLength(before - calls.slice(0, before).filter(({ url }) => url.startsWith("/api/tags")).length);
    await user.click(within(sheet).getByRole("button", { name: "Show 1 work" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stay in sight while they hide works, each to take off", async () => {
    const user = userEvent.setup();
    open("/shelf?view=favorites&tag=t1");
    expect(await screen.findByRole("heading", { name: "Nothing fits these filters" })).toBeInTheDocument();
    const on = await screen.findByRole("group", { name: "Filters in use" });
    await user.click(await within(on).findByRole("button", { name: "Stop filtering by Favorites" }));
    expect(titles()).toEqual(["Paged Archive"]);
    await user.click(await within(screen.getByRole("group", { name: "Filters in use" })).findByRole("button", { name: "Stop filtering by Calm" }));
    expect(titles()).toHaveLength(4);
    expect(address).toBe("/shelf");
  });

  it("make a tag and delete one after saying what it is on", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf?tag=t1", { more: [post("/api/tags", { id: "t3" }), del("/api/tags/t1", {})] });
    await user.click(await screen.findByRole("button", { name: "More for your shelf" }));
    await user.click(await screen.findByRole("menuitem", { name: "Tags" }));
    await user.type(await screen.findByRole("textbox", { name: "New tag" }), "Sad{Enter}");
    await waitFor(() => expect(calls).toContainEqual({ url: "/api/tags", method: "POST", body: { name: "Sad" } }));
    await user.click(await screen.findByRole("button", { name: "Delete the tag Calm" }));
    const question = await screen.findByRole("dialog", { name: "Delete the tag “Calm”?" });
    expect(question).toHaveTextContent("It comes off 1 work. The work itself stays.");
    await user.click(within(question).getByRole("button", { name: "Delete tag" }));
    await waitFor(() => expect(address).toBe("/shelf"));        // and it filters no more
  });
});

describe("the menu of a work", () => {
  it("goes on reading where you are", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "More for The Irregular Chronicle" }));
    expect(await screen.findByRole("menuitem", { name: "Continue" })).toHaveAttribute("href", "/read/u17?work=w1&track=t1");
  });

  it.each([
    ["Add to favorites", "w1", "The Irregular Chronicle", { favorite: true }, "Added to favorites"],
    ["Unpin", "w2", "Zebra Tales", { pinned: false }, "No longer pinned"],
    ["Mark as finished", "w1", "The Irregular Chronicle", { completed: true }, "Marked as finished"],
  ] as const)("%s, and says so", async (item, id, work, body, said) => {
    const user = userEvent.setup();
    const calls = open("/shelf", { more: [post(`/api/shelf/${id}`, {})] });
    await choose(user, work, item);
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(calls).toContainEqual({ url: `/api/shelf/${id}`, method: "POST", body });
    expect(calls.filter(({ url }) => url === "/api/shelf").length).toBeGreaterThan(1);
  });

  it("removes a work after the same facts its own page gives", async () => {
    const user = userEvent.setup();
    const summary = { work_id: "w1", files: 3, bytes: 9_000_000, has_progress: true, is_followed: false };
    const calls = open("/shelf", { more: [get("/api/shelf/w1/removal-summary", summary), del("/api/shelf/w1", {})] });
    await choose(user, "The Irregular Chronicle", "Remove from shelf");
    const dialog = await screen.findByRole("dialog", { name: "Remove from shelf" });
    expect(dialog).toHaveTextContent(/3 downloaded files/);
    expect(dialog).toHaveTextContent(/reading progress/i);
    await user.click(within(dialog).getByRole("button", { name: "Keep the files" }));
    await waitFor(() => expect(calls.find(({ method }) => method === "DELETE")?.url).toBe("/api/shelf/w1?delete_files=false"));
  });

  it("removes at once what has nothing to lose", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf", { more: [get("/api/shelf/w2/removal-summary", { work_id: "w2", files: 0, bytes: 0, has_progress: false, is_followed: true }), del("/api/shelf/w2", {})] });
    await choose(user, "Zebra Tales", "Remove from shelf");
    await waitFor(() => expect(calls.some(({ method }) => method === "DELETE")).toBe(true));
    expect(calls.filter(({ method }) => method === "DELETE")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says what went wrong, and the works stay", async () => {
    const user = userEvent.setup();
    open("/shelf", { more: [post("/api/shelf/w1", { error: { message: "No room left" } }, 507)] });
    await choose(user, "The Irregular Chronicle", "Pin to the front");
    expect(await screen.findByRole("alert")).toHaveTextContent("No room left");
    expect(titles()).toHaveLength(4);
  });

  it("deletes the downloads of one work", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf", { more: [del("/api/works/w3/files", { deleted_files: 2, freed_bytes: 5 * MB })] });
    await choose(user, "Paged Archive", "Delete downloads");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.some(({ method, url }) => method === "DELETE" && url === "/api/works/w3/files")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("choosing several", () => {
  const start = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "More for your shelf" }));
    await user.click(await screen.findByRole("menuitem", { name: "Choose several" }));
    return screen.findByRole("toolbar", { name: "What to do with them" });
  };
  it("does one thing to all that were chosen", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf", { more: [post("/api/shelf/batch", { affected: 2 })] });
    const bar = await start(user);
    await user.click(screen.getByRole("checkbox", { name: "The Irregular Chronicle" }));
    await user.click(screen.getByRole("checkbox", { name: "Zebra Tales" }));
    expect(bar).toHaveTextContent("2 selected");
    await user.click(within(bar).getByRole("button", { name: "Actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Mark as finished" }));
    await waitFor(() => expect(calls.find(({ url }) => url === "/api/shelf/batch")?.body).toEqual({ work_ids: ["w1", "w2"], action: "complete" }));
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
  });

  it("frees room: only works with files are asked about", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf?view=downloaded", { more: [post("/api/shelf/batch", { deleted_files: 3, freed_bytes: 6 * MB })] });
    await user.click(await screen.findByRole("button", { name: "Free up space" }));
    const bar = await screen.findByRole("toolbar");
    await user.click(within(bar).getByRole("button", { name: "Choose all" }));
    await user.click(within(bar).getByRole("button", { name: "Actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete downloads" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete the downloads of 2 works?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.find(({ url }) => url === "/api/shelf/batch")?.body).toEqual({ work_ids: ["w3", "w4"], action: "delete_files" }));
  });

  it("sends more than the library takes at once in parts", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 250 }, (_, at) => ({ ...ENTRY, work_id: `m${at}`, title: `Many ${at}` }));
    const calls = open("/shelf", { entries: many, more: [post("/api/shelf/batch", { affected: 1 })] });
    const bar = await start(user);
    await user.click(within(bar).getByRole("button", { name: "Choose all" }));
    await user.click(within(bar).getByRole("button", { name: "Actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from shelf" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove 250 works from your shelf?" })).getByRole("button", { name: "Remove from shelf" }));
    await waitFor(() => expect(calls.filter(({ url }) => url === "/api/shelf/batch").map(({ body }) => (body as { work_ids: string[] }).work_ids.length)).toEqual([200, 50]));
  });
});

it("shows somebody who is not a manager nothing about deleting files", async () => {
  const user = userEvent.setup();
  mockApi([get("/api/shelf", { view: "all", entries: SHELF }), get("/api/follows", { follows: [] }), TAGS]);
  const everybody = accounts.useAccounts;
  vi.spyOn(accounts, "useAccounts").mockImplementation(() => ({ ...everybody(), account: { id: "p2", name: "Omar", icon: "cat", color: "sea", is_manager: false, is_protected: false } }));
  renderWithProviders(<ShelfScreen />, { route: "/shelf?view=downloaded" });
  await screen.findByText(/^2 works, /);
  expect(screen.queryByRole("button", { name: "Free up space" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "More for Paged Archive" }));
  expect(await screen.findByRole("menuitem", { name: "Remove from shelf" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Delete downloads" })).toBeNull();
});

describe("what can go wrong", () => {
  it("says it in the person's language", async () => {
    mockApi([get("/api/shelf", { error: { code: "SERVICE_UNAVAILABLE", message: "Service temporarily unavailable" } }, 503)]);
    renderWithProviders(<ShelfScreen />, { language: "ar" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/تعذّر إكمال الطلب/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("Service temporarily unavailable");
  });

  it("keeps the works when only the refresh failed", async () => {
    const user = userEvent.setup();
    let answers = 0;
    open("/shelf", { more: [post("/api/shelf/w1", {}), { match: (url) => url === "/api/shelf" && ++answers > 1, payload: { error: { message: "Busy" } }, status: 503 }] });
    await choose(user, "The Irregular Chronicle", "Pin to the front");
    expect(await screen.findByText("Busy")).toBeInTheDocument();
    expect(titles()).toHaveLength(4);
  });

  it("invites somebody whose shelf is empty", async () => {
    open("/shelf", { entries: [], follows: [] });
    expect(await screen.findByRole("heading", { name: "Nothing on this shelf yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Find something to read" })).toHaveAttribute("href", "/discover");
    // There is nothing to find, sort or look at in another way, and nobody needs five noughts.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sort and filter" })).toBeNull();
    expect(screen.queryByRole("group", { name: "How works are shown" })).toBeNull();
    expect(tab(/^Reading/)).toHaveTextContent(/^Reading$/);
  });
});

describe("new chapters", () => {
  const OTHER: Follow = { ...FOLLOW, work_id: "x9", work_title: "Only Followed", track_id: "t9", unseen_releases: 2, newest_release_at: "2026-12-30T10:00:00+00:00" };
  it("stand as works, the newest first, with what is followed but not on the shelf", async () => {
    open("/shelf?view=new", { follows: [FOLLOW, OTHER, { ...OTHER, language: "ar", track_id: "t10", unseen_releases: 1 }] });
    await screen.findByRole("link", { name: "Zebra Tales", current: false });
    await waitFor(() => expect(titles()).toEqual(["Zebra Tales", "Only Followed"]));
    expect(within(screen.getByRole("list", { name: "New chapters" })).getAllByText("3 new")).toHaveLength(2);
    expect(tab(/^New chapters/)).toHaveTextContent("New chapters2");
    expect(tab(/^All/)).toHaveTextContent("All4");                 // it is not on the shelf
    expect(screen.getByText("Today")).toBeInTheDocument();
  });

  it("leaves out what is only followed while several are chosen: nothing here can be done with it", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf?view=new", { follows: [FOLLOW, OTHER], more: [post("/api/shelf/batch", { affected: 1 })] });
    await waitFor(() => expect(titles()).toEqual(["Zebra Tales", "Only Followed"]));
    await user.click(screen.getByRole("button", { name: "More for your shelf" }));
    await user.click(await screen.findByRole("menuitem", { name: "Choose several" }));
    const bar = await screen.findByRole("toolbar", { name: "What to do with them" });
    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual(["Zebra Tales"]);
    await user.click(within(bar).getByRole("button", { name: "Choose all" }));
    expect(bar).toHaveTextContent("1 selected");
    await user.click(within(bar).getByRole("button", { name: "Actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add to favorites" }));
    await waitFor(() => expect(calls.find(({ url }) => url === "/api/shelf/batch")?.body).toEqual({ work_ids: ["w2"], action: "favorite" }));
    await waitFor(() => expect(titles()).toEqual(["Zebra Tales", "Only Followed"]));
  });

  it("offers no choosing where everything is only followed", async () => {
    const user = userEvent.setup();
    open("/shelf?view=new", { entries: [], follows: [OTHER] });
    await waitFor(() => expect(titles()).toEqual(["Only Followed"]));
    await user.click(screen.getByRole("button", { name: "More for your shelf" }));
    expect(await screen.findByRole("menuitem", { name: "Choose several" })).toBeDisabled();
  });

  it("can be marked as seen", async () => {
    const user = userEvent.setup();
    const calls = open("/shelf?view=new", { more: [post("/api/follows/w2/seen", { marked: 3 })] });
    await choose(user, "Zebra Tales", "Mark as seen");
    await waitFor(() => expect(calls.some(({ url }) => url === "/api/follows/w2/seen")).toBe(true));
  });
});
