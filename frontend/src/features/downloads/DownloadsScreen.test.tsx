/** Downloads: what is on its way, what waits, what needs somebody, what has come; and only the buttons this person may use. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { Toasts } from "@/components/Toast";
import { del, get, mockApi, post, type Route } from "@/test/http";
import { renderLive, renderWithProviders } from "@/test/render";
import { DownloadsScreen } from "./DownloadsScreen";

const batch = (id: string, more: object = {}) => ({ batch_id: id, state: "active", completed: 0, failed: 0, pending: 0, canceled: 0, skipped: 0,
  counts: {}, works: [{ work_id: `w-${id}`, title: `Work ${id}` }], works_total: 1, mine: true, may_change: true, ...more });
const RUNNING = batch("b1", { completed: 2, pending: 3, counts: { COMPLETED: 2, QUEUED: 2, DOWNLOADING: 1 } });
const FAILED = batch("b2", { state: "completed_with_issues", completed: 4, failed: 1, skipped: 1, counts: { COMPLETED: 4, FAILED: 1 } });
const DONE = batch("b3", { state: "completed", completed: 7, counts: { COMPLETED: 7 } });
const detail = (of: object, jobs: object[], more: object = {}) => ({ ...of, jobs, jobs_total: jobs.length, limit: 500, ...more });
const job = (id: string, more: object = {}) => ({ id, reading_unit_id: `u-${id}`, work_id: "w1", state: "COMPLETED", available: true, unit_title: `Chapter ${id}`, ...more });
const list = (...batches: object[]) => get("/api/downloads", { batches });

const member = [get("/api/profiles", { profiles: [
  { id: "first", name: "Sara", is_manager: true }, { id: "p2", name: "Omar", is_manager: false }], current: "p2", setup_required: false })];

const group = (name: string) => screen.findByRole("region", { name });
const row = async (work: string) => (await screen.findByRole("link", { name: work })).closest("li") as HTMLElement;

afterEach(() => vi.unstubAllGlobals());

describe("Downloads", () => {
  it("puts each download where it stands, in words and as a bar", async () => {
    mockApi([list(RUNNING, FAILED, DONE,
      batch("b4", { state: "paused", completed: 1, pending: 1, counts: { COMPLETED: 1, QUEUED: 1 } }),
      batch("b5", { pending: 2, counts: { QUEUED: 2 } }),
      batch("b6", { pending: 1, counts: { RETRY_WAIT: 1 } }),
      batch("b7", { state: "canceled", canceled: 2, counts: { CANCELED: 2 } }))]);
    renderWithProviders(<DownloadsScreen />);
    const now = await group("On their way");
    expect(within(now).getByText("2 of 5 done")).toBeInTheDocument();
    expect(within(now).getByRole("progressbar", { name: /work b1/i })).toHaveAttribute("value", "2");
    expect(within(now).getByRole("progressbar")).toHaveAttribute("max", "5");
    expect(within(now).getAllByRole("link")).toHaveLength(1);
    const waiting = await group("Waiting");
    expect(waiting).toHaveTextContent(/Work b4.*Paused.*Work b5.*In line.*Work b6.*goes on by itself/);
    const needs = await group("Needs you");
    expect(needs).toHaveTextContent(/Work b2.*1 failed/);
    const done = await group("Done");
    expect(done).toHaveTextContent(/Work b3.*7 chapters.*Work b7.*2 canceled/);
    expect(within(done).queryByRole("progressbar")).not.toBeInTheDocument();     // nothing is left to come
  });

  it("keeps a download under way while its next chapter is in line", async () => {
    mockApi([list(batch("b1", { completed: 2, pending: 1, counts: { COMPLETED: 2, QUEUED: 1 } }))]);
    renderWithProviders(<DownloadsScreen />);
    expect(await group("On their way")).toBeInTheDocument();
  });

  it("says why something failed without being asked, each reason once, and opens no download for it", async () => {
    const calls = mockApi([list({ ...FAILED, failed: 4, problems: { parser_failure: 1, not_found: 2, storage_full: 1 } })]);
    renderWithProviders(<DownloadsScreen />);
    const needs = await group("Needs you");
    expect(within(needs).getAllByText(/could not give this chapter/i)).toHaveLength(1);
    expect(within(needs).getByText(/no room/i)).toBeInTheDocument();
    expect(within(needs).getByRole("link", { name: "See storage" })).toHaveAttribute("href", "/settings/downloads#storage");
    expect(calls.filter((call) => call.url.startsWith("/api/downloads/"))).toEqual([]);
  });

  it("sends a download that waits for a sign-in to the sources", async () => {
    const waiting = batch("b1", { pending: 1, counts: { WAITING_FOR_SESSION: 1 } });
    mockApi([list(waiting)]);
    renderWithProviders(<DownloadsScreen />);
    const needs = await group("Needs you");
    expect(within(needs).getByText(/wants a sign-in first/i)).toBeInTheDocument();
    expect(within(needs).getByRole("link", { name: "Open sources" })).toHaveAttribute("href", "/sources");
  });

  it("pauses, goes on, tries again, and asks before it cancels", async () => {
    const calls = mockApi([list(RUNNING, FAILED, batch("b4", { state: "paused", pending: 1, counts: { QUEUED: 1 } })),
      ...["b1/pause", "b4/resume", "b2/retry-failed", "b1/cancel"].map((path) => post(`/api/downloads/${path}`, {}))]);
    const user = userEvent.setup();
    renderWithProviders(<DownloadsScreen />);
    await user.click(await screen.findByRole("button", { name: "Pause Work b1" }));
    await user.click(await screen.findByRole("button", { name: "Go on with Work b4" }));
    await user.click(await screen.findByRole("button", { name: "Try again: Work b2" }));
    await user.click(await screen.findByRole("button", { name: "More for Work b1" }));
    await user.click(screen.getByRole("menuitem", { name: "Cancel the download" }));
    const posts = () => calls.filter((call) => call.method === "POST").map((call) => call.url);
    expect(posts()).toEqual(["/api/downloads/b1/pause", "/api/downloads/b4/resume", "/api/downloads/b2/retry-failed"]);
    const dialog = await screen.findByRole("dialog", { name: /cancel the download of work b1/i });
    expect(dialog).toHaveTextContent("3 chapters will not come");
    expect(within(dialog).getByRole("button", { name: "Keep downloading" })).toHaveFocus();     // "Cancel" would name both buttons
    await user.click(within(dialog).getByRole("button", { name: "Cancel the download" }));
    await waitFor(() => expect(posts()).toContain("/api/downloads/b1/cancel"));
  });

  it("says so when the queue refuses, and keeps the download where it is", async () => {
    mockApi([list(RUNNING), post("/api/downloads/b1/pause", { error: { message: "Pause unavailable" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<><DownloadsScreen /><Toasts /></>);
    await user.click(await screen.findByRole("button", { name: "Pause Work b1" }));
    expect(await screen.findByText("Pause unavailable")).toBeInTheDocument();
    expect(await row("Work b1")).toBeInTheDocument();
  });

  it("offers somebody else's download for reading only, and the household's list to its manager", async () => {
    const theirs = { mine: false, may_change: false };
    mockApi([...member, list({ ...RUNNING, ...theirs }, { ...FAILED, ...theirs },
      { ...batch("b5", { pending: 1, counts: { WAITING_FOR_SESSION: 1 } }) }, DONE),
      get("/api/downloads/b3", detail(DONE, [job("1")]))]);
    const user = userEvent.setup();
    renderWithProviders(<AccountProvider><DownloadsScreen /></AccountProvider>);
    await group("On their way");
    expect(screen.queryByRole("region", { name: "Needs you" })).not.toBeInTheDocument();
    expect(await group("Done")).toHaveTextContent(/Work b2.*1 failed/);
    expect(await group("Waiting")).toHaveTextContent(/Work b5.*until the source is signed in/i);
    for (const name of [/Pause Work b1/, /try again/i, /More for Work b1/, /clear this list/i]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open sources" })).not.toBeInTheDocument();
    // A file leaves the library for everybody, so only a manager deletes one. Anybody may take a copy.
    await user.click(screen.getByRole("button", { name: "Show chapters of Work b3" }));
    await user.click(await screen.findByRole("button", { name: "More for Chapter 1" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Save to this device"]);
  });

  it("clears only the list, for everybody, and says what stays", async () => {
    const calls = mockApi([list(DONE), del("/api/downloads/history", { removed: 1 })]);
    const user = userEvent.setup();
    renderWithProviders(<DownloadsScreen />);
    await user.click(await screen.findByRole("button", { name: "Clear this list" }));
    const dialog = await screen.findByRole("dialog", { name: /clear the list/i });
    expect(dialog).toHaveTextContent(/files stay.*reading progress/i);
    await user.click(within(dialog).getByRole("button", { name: "Clear this list" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url.startsWith("/api/downloads/history"))).toBe(true));
  });

  it("shows older ones when there are more than the first page", async () => {
    const calls = mockApi([list(...Array.from({ length: 20 }, (_, index) => ({ ...DONE, batch_id: `d${index}` })))]);
    const user = userEvent.setup();
    renderWithProviders(<DownloadsScreen />);
    await user.click(await screen.findByRole("button", { name: "Show older ones" }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/downloads?limit=200")).toBe(true));
  });

  it("says plainly when nothing has been downloaded", async () => {
    mockApi([list()]);
    renderWithProviders(<DownloadsScreen />);
    expect(await screen.findByRole("heading", { name: "Nothing downloaded yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to the shelf" })).toHaveAttribute("href", "/shelf");
  });

  it("speaks Arabic, with its numbers", async () => {
    mockApi([list(batch("b7", { state: "canceled", canceled: 2, counts: { CANCELED: 2 } }))]);
    renderWithProviders(<DownloadsScreen />, { language: "ar" });
    expect(await group("انتهت")).toHaveTextContent("أُلغي اثنان");
  });

  it("follows the library live, and re-reads only for its own news", async () => {
    const calls = mockApi([list(RUNNING)]);
    const { emit } = renderLive(<DownloadsScreen />);
    await row("Work b1");
    const reads = () => calls.filter((call) => call.url.startsWith("/api/downloads") && call.method === "GET").length;
    const before = reads();
    act(() => { emit("download.batch", { batch_id: "b1", queued: 3 }); });
    await waitFor(() => expect(reads()).toBe(before + 1));
    act(() => { emit("shelf.changed", { work_id: "w1" }); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads()).toBe(before + 1);
  });
});

describe("the chapters of a download", () => {
  const open = async (...routes: Route[]) => {
    const calls = mockApi([list(RUNNING), ...routes]);
    const user = userEvent.setup();
    const live = renderLive(<DownloadsScreen />);
    const within1 = within(await row("Work b1"));
    expect(calls.filter((call) => call.url.startsWith("/api/downloads/b1"))).toHaveLength(0);    // asked for only when opened
    await user.click(within1.getByRole("button", { name: "Show chapters of Work b1" }));
    return { calls, user, inside: within1, ...live };
  };
  const chapter = async (title: string) => (await screen.findByText(title)).closest("li") as HTMLElement;

  it("open in the format that is there, and fold away again", async () => {
    const { user, inside } = await open(get("/api/downloads/b1", detail(RUNNING, [job("1", { available_format: "pdf" })])));
    expect(await inside.findByRole("link", { name: "Chapter 1" })).toHaveAttribute("href", "/read/u-1?work=w1&format=pdf");
    await user.click(inside.getByRole("button", { name: "Hide chapters of Work b1" }));
    expect(screen.queryByText("Chapter 1")).not.toBeInTheDocument();
    expect(inside.getByRole("button", { name: "Show chapters of Work b1" })).toHaveAttribute("aria-expanded", "false");
  });

  it.each([["says it is gone", false, true], ["does not say", undefined, false], ["says nothing of it", null, false]] as const)(
    "are never offered for reading when the library %s", async (_how, available, gone) => {
      // The reader stays the final authority; but a file the library does not vouch for is no link, and not called lost either.
      await open(get("/api/downloads/b1", detail(RUNNING, [job("5", { available })])));
      const item = await chapter("Chapter 5");
      expect(within(item).queryByRole("link")).not.toBeInTheDocument();
      expect(within(item).queryByRole("button")).not.toBeInTheDocument();
      if (gone) expect(item).toHaveTextContent("The file is no longer here");
      else { expect(item).toHaveTextContent("Completed"); expect(item).not.toHaveTextContent("no longer here"); }
    });

  it("show how far one has come", async () => {
    await open(get("/api/downloads/b1", detail(RUNNING, [job("4", { state: "DOWNLOADING", available: false, bytes_done: 50, bytes_total: 100 })])));
    const item = await chapter("Chapter 4");
    expect(item).toHaveTextContent("Downloading");
    expect(within(item).getByRole("progressbar", { name: /chapter 4/i })).toHaveAttribute("value", "50");
    expect(within(item).getByRole("progressbar")).toHaveAttribute("max", "100");
  });

  it("say why one failed in our words, never in the source's own", async () => {
    await open(get("/api/downloads/b1", detail(RUNNING, [job("2", { state: "FAILED", available: false, error_category: "transport",
      last_error: "timed out at https://private.invalid/?token=secret" })])));
    const item = await chapter("Chapter 2");
    expect(item).toHaveTextContent("The source could not be reached");
    expect(item).not.toHaveTextContent("token=secret");
  });

  it("go on to the next page, where a failed one can be", async () => {
    const { user, inside, calls } = await open(
      { match: (url) => url === "/api/downloads/b1?offset=500", payload: detail(RUNNING, [job("last", { state: "FAILED", available: false })], { jobs_total: 501 }) },
      get("/api/downloads/b1", detail(RUNNING, [job("1")], { jobs_total: 501 })));
    await user.click(await inside.findByRole("button", { name: "Next page" }));
    expect(await inside.findByText("Chapter last")).toBeInTheDocument();
    expect(calls.some((call) => call.url === "/api/downloads/b1?offset=500")).toBe(true);
    await user.click(inside.getByRole("button", { name: "Previous page" }));
    expect(await inside.findByText("Chapter 1")).toBeInTheDocument();
  });

  it("are deleted after a question, by who manages the library", async () => {
    const { user, calls } = await open(get("/api/downloads/b1", detail(RUNNING, [job("1")])), del("/api/units/u-1/files", { deleted_files: 1, freed_bytes: 10 }));
    await user.click(await screen.findByRole("button", { name: "More for Chapter 1" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete download" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete files" }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/units/u-1/files")).toBe(true));
  });

  it("are read again when files are deleted somewhere else, and the list is not", async () => {
    const answers = [true, false].map((available) => detail(RUNNING, [job("1", { available })]));
    const { inside, emit, calls } = await open({ match: (url) => url.split("?")[0] === "/api/downloads/b1",
      get payload() { return answers.length > 1 ? answers.shift() : answers[0]; } });
    await inside.findByRole("link", { name: "Chapter 1" });
    const lists = () => calls.filter((call) => call.url.split("?")[0] === "/api/downloads").length, before = lists();
    act(() => { emit("shelf.changed", { work_id: "w1", action: "files_deleted", files: 1 }); });
    await waitFor(() => expect(inside.queryByRole("link", { name: "Chapter 1" })).not.toBeInTheDocument());
    expect(inside.getByText("The file is no longer here")).toBeInTheDocument();
    expect(lists()).toBe(before);
  });
});
