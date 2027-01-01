/** Who is reading comes before anything that is somebody's, and nobody's place or words land in another account. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { setAccount } from "@/api/account";
import { api } from "@/api/client";
import { I18nProvider } from "@/i18n/i18n";
import { page } from "@/lib/page";
import { personal } from "@/lib/storage";
import { TestProviders } from "@/test/providers";
import { App } from "./App";
import { AccountProvider, useAccounts } from "./accounts";
import { LiveProvider } from "./live";
import { useResource } from "@/api/useApi";

const SARA = { id: "first", name: "Sara", icon: "cat", color: "violet", is_manager: true, is_protected: true };
const OMAR = { id: "p2", name: "عمر", icon: "moon", color: "sea", is_manager: false, is_protected: false };
const PROFILES = { profiles: [SARA, OMAR], current: "first", setup_required: false, can_create: true, limit: 12 };

type Answer = { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };
/** Each address answers what the test says now, so an answer can change in between. */
let answers: Record<string, (call: Call) => Answer>;
let calls: Call[];
const problem = (status: number, code: string, more = {}) => ({ status, body: { error: { code, message: code, ...more } } });
const sent = (what: string) => calls.filter((call) => `${call.method} ${call.url}` === what);

class Stream {
  static opened: Stream[] = [];
  closed = false;
  onerror = null;
  constructor(readonly url: string) { Stream.opened.push(this); }
  addEventListener() {}
  close() { this.closed = true; }
}

beforeEach(() => {
  calls = [];
  Stream.opened = [];
  window.sessionStorage.clear();
  answers = { "GET /api/profiles": () => ({ body: PROFILES }), "GET /api/thing": () => ({ body: { words: "Sara's own" } }) };
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const call = { url: input, method: init.method ?? "GET", headers: init.headers as Record<string, string>,
                   body: typeof init.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const { status = 200, body = {} } = await (answers[`${call.method} ${input}`] ?? (() => problem(404, "NOT_FOUND")))(call);
    return new Response(JSON.stringify(body), { status });
  }));
  vi.spyOn(page, "reload").mockImplementation(() => {});
  vi.spyOn(page, "goHome").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setAccount(null); });

function Screen() {
  const { account, supported, switchAccount } = useAccounts();
  const { data, reload } = useResource<{ words: string }>("/api/thing");
  return <>
    <h1>{supported ? account.name : "the only reader"}</h1>
    <p>{data?.words}</p>
    <input aria-label="note" />
    <button type="button" onClick={reload}>read again</button>
    <button type="button" onClick={() => { void api.post("/api/thing", { a: 1 }).catch(() => {}); }}>write</button>
    <button type="button" onClick={() => void switchAccount()}>leave</button>
  </>;
}
const open = (language: "en" | "ar" = "en") => render(
  <I18nProvider language={language}><MemoryRouter><AccountProvider><LiveProvider><Screen /></LiveProvider></AccountProvider></MemoryRouter></I18nProvider>);

describe("a server from before accounts", () => {
  it("has one reader, and is told nothing about accounts", async () => {
    answers["GET /api/profiles"] = () => problem(404, "NOT_FOUND");
    open();
    expect(await screen.findByRole("heading", { name: "the only reader" })).toBeInTheDocument();
    await waitFor(() => expect(sent("GET /api/thing")).toHaveLength(1));
    expect(sent("GET /api/thing")[0]!.headers).not.toHaveProperty("X-OneShelf-Profile");
    expect(Stream.opened[0]!.url).toBe("/api/events");
  });
});

describe("an account that is signed in", () => {
  it("is known before anything of it is asked for, and named by every request and by the stream", async () => {
    let known!: (answer: { body: unknown }) => void;
    answers["GET /api/profiles"] = () => new Promise((resolve) => { known = resolve; });
    const user = userEvent.setup();
    open();
    await act(async () => { await Promise.resolve(); });
    expect(calls.map((call) => call.url)).toEqual(["/api/profiles"]);
    expect(Stream.opened).toEqual([]);

    await act(async () => known({ body: PROFILES }));
    expect(await screen.findByText("Sara's own")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "write" }));
    for (const call of calls.slice(1)) expect(call.headers["X-OneShelf-Profile"]).toBe("first");
    expect(Stream.opened.map((stream) => stream.url)).toEqual(["/api/events?profile=first"]);
  });

  it("keeps its choices on this device apart from everybody else's", async () => {
    open();
    await screen.findByRole("heading", { name: "Sara" });
    personal.set("view", "list");
    setAccount("p2");
    expect(personal.get("view")).toBeNull();
    setAccount("first");
    expect(personal.get("view")).toBe("list");
  });
});

describe("who is reading?", () => {
  beforeEach(() => { answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, current: null } }); });

  it("stands before everything when nobody is signed in, and opens an account without a password at once", async () => {
    const user = userEvent.setup();
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Who is reading?" })).toBeInTheDocument();
    expect(calls.map((call) => call.url)).toEqual(["/api/profiles"]);
    answers["POST /api/profiles/p2/select"] = () => {
      answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, current: "p2" } });
      return { body: {} };
    };
    await user.click(screen.getByRole("button", { name: "عمر" }));
    expect(await screen.findByRole("heading", { name: "عمر" })).toBeInTheDocument();
    expect(sent("POST /api/profiles/p2/select")[0]!.body).toEqual({ remember: true });
    expect(page.reload).not.toHaveBeenCalled();                 // nothing of anybody was on the screen yet
  });

  it("asks for the password of a protected one, says when it is wrong, and lets a tick decide about staying", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Sara" }));
    const field = screen.getByLabelText("Password for Sara");
    expect(field).toHaveFocus();
    answers["POST /api/profiles/first/select"] = () => problem(401, "WRONG_PASSWORD");
    await user.type(field, "guess12");
    await user.click(screen.getByRole("switch", { name: /keep me signed in/i }));
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByText(/that is not the password/i)).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(sent("POST /api/profiles/first/select").at(-1)!.body).toEqual({ remember: false, password: "guess12" });
  });

  it("says that a restored account waits for a manager", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Sara" }));
    answers["POST /api/profiles/first/select"] = () => problem(401, "WRONG_PASSWORD", { locked: true });
    await user.type(screen.getByLabelText("Password for Sara"), "guess12{Enter}");
    expect(await screen.findByText(/manager/i, { selector: ".formfield__problem" })).toBeInTheDocument();
  });

  it("counts down after too many tries, keeping what was typed, and sends nothing meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      open();
      await user.click(await screen.findByRole("button", { name: "Sara" }));
      answers["POST /api/profiles/first/select"] = () => problem(429, "TOO_MANY_ATTEMPTS", { retry_after: 65 });
      const field = screen.getByLabelText("Password for Sara");
      await user.type(field, "guess12{Enter}");
      const button = await screen.findByRole("button", { name: /try again in 1:0/i });
      await user.click(button);
      await user.type(field, "{Enter}");
      expect(sent("POST /api/profiles/first/select")).toHaveLength(1);
      expect(field).toHaveValue("guess12");
      await act(async () => { await vi.advanceTimersByTimeAsync(66_000); });
      await user.click(screen.getByRole("button", { name: "Open" }));
      expect(sent("POST /api/profiles/first/select")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("when the account is gone while it is on the screen", () => {
  it("asks who is reading, and starts the page afresh for whoever comes in", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    answers["GET /api/thing"] = () => problem(401, "PROFILE_REQUIRED");
    answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, current: null } });
    await user.click(screen.getByRole("button", { name: "read again" }));
    expect(await screen.findByRole("heading", { name: "Who is reading?" })).toBeInTheDocument();
    expect(screen.queryByText("Sara's own")).not.toBeInTheDocument();
    expect(Stream.opened[0]!.closed).toBe(true);
    answers["POST /api/profiles/p2/select"] = () => ({ body: {} });
    await user.click(screen.getByRole("button", { name: "عمر" }));
    await waitFor(() => expect(page.reload).toHaveBeenCalledTimes(1));
  });

  it("leaves the page alone when only the way in from outside is missing", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    answers["GET /api/thing"] = () => problem(401, "REMOTE_AUTH_REQUIRED");
    await user.click(screen.getByRole("button", { name: "read again" }));
    await waitFor(() => expect(sent("GET /api/thing")).toHaveLength(2));
    expect(screen.queryByText("Who is reading?")).not.toBeInTheDocument();
  });

  it("starts the page again when another tab changed the account, but not for ever", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    answers["POST /api/thing"] = () => problem(409, "PROFILE_CHANGED");
    await user.click(screen.getByRole("button", { name: "write" }));
    await waitFor(() => expect(page.reload).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "write" }));
    await waitFor(() => expect(sent("GET /api/profiles")).toHaveLength(2));   // asks instead
    expect(page.reload).toHaveBeenCalledTimes(1);
  });
});

describe("switching account", () => {
  it("lets what was being saved arrive, closes the stream, signs out and starts again at home", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    let saved!: (answer: { body: unknown }) => void;
    answers["POST /api/thing"] = () => new Promise((resolve) => { saved = resolve; });
    answers["POST /api/profiles/sign-out"] = () => ({ body: {} });
    await user.click(screen.getByRole("button", { name: "write" }));
    await user.click(screen.getByRole("button", { name: "leave" }));
    await waitFor(() => expect(Stream.opened[0]!.closed).toBe(true));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(sent("POST /api/profiles/sign-out")).toHaveLength(0);
    await act(async () => saved({ body: {} }));
    await waitFor(() => expect(page.goHome).toHaveBeenCalledTimes(1));
    expect(sent("POST /api/profiles/sign-out")).toHaveLength(1);
  });

  it("tells the other tabs of the browser, and a tab that is told starts again at once", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    answers["POST /api/profiles/sign-out"] = () => ({ body: {} });
    await user.click(screen.getByRole("button", { name: "leave" }));
    await waitFor(() => expect(page.goHome).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem("oneshelf.accountChanged")).not.toBeNull();
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "oneshelf.accountChanged", newValue: "1" })));
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("stays where it was when signing out fails", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("Sara's own");
    answers["POST /api/profiles/sign-out"] = () => problem(500, "INTERNAL");
    await user.click(screen.getByRole("button", { name: "leave" }));
    expect(await screen.findByRole("heading", { name: "Sara" })).toBeInTheDocument();
    expect(page.goHome).not.toHaveBeenCalled();
  });
});

describe("a manager without a password", () => {
  const bare = { ...SARA, is_protected: false };
  const needs = problem(409, "MANAGER_PASSWORD_REQUIRED");
  let protectedNow: boolean;
  beforeEach(() => {
    protectedNow = false;
    answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, profiles: [{ ...bare, is_protected: protectedNow }, OMAR], manager_password_required: !protectedNow } });
    answers["POST /api/thing"] = () => (protectedNow ? { body: {} } : needs);
    answers["PUT /api/profiles/first/password"] = () => { protectedNow = true; return { body: {} }; };
  });

  it("sets one in front of what was being done, and that then goes on by itself", async () => {
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByLabelText("note"), "half written");
    await user.click(screen.getByRole("button", { name: "write" }));
    const dialog = await screen.findByRole("dialog", { name: "Set a password for your account first" });
    await user.type(within(dialog).getByLabelText("New password"), "secret1");
    await user.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(sent("PUT /api/profiles/first/password")[0]!.body).toEqual({ new_password: "secret1" });
    expect(sent("POST /api/thing").map((call) => call.body)).toEqual([{ a: 1 }, { a: 1 }]);
    expect(screen.getByLabelText("note")).toHaveValue("half written");
  });

  it("asks once for several requests, and leaves reading alone for a while after Not now", async () => {
    answers["GET /api/thing"] = () => needs;
    const user = userEvent.setup();
    open();
    expect(await screen.findAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await user.click(screen.getByRole("button", { name: "read again" }));
    await waitFor(() => expect(sent("GET /api/thing")).toHaveLength(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Something pressed is another matter.
    await user.click(screen.getByRole("button", { name: "write" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("does not ask for a second one when the refusal is about somebody else", async () => {
    protectedNow = true;
    answers["POST /api/thing"] = () => needs;
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "write" }));
    await waitFor(() => expect(sent("POST /api/thing")).toHaveLength(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("an account that manages nothing", () => {
  const openAs = (current: string, route: string) => {
    answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, current } });
    return render(<TestProviders route={route}><AccountProvider><App /></AccountProvider></TestProviders>);
  };

  it("is not shown what only a manager may change, also not by its address", async () => {
    const user = userEvent.setup();
    const first = openAs("p2", "/settings/remote");
    expect(await screen.findByRole("heading", { level: 1, name: "Look and language" })).toBeInTheDocument();
    for (const name of ["Sources", "Backup", "Access from outside", "Advanced"]) expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /your account/i }));
    expect(screen.queryByRole("menuitem", { name: "Sources" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /switch account/i })).toBeInTheDocument();
    first.unmount();
    openAs("first", "/settings/remote");
    expect(await screen.findByRole("heading", { level: 1, name: "Access from outside" })).toBeInTheDocument();
  });
});

describe("the mark of the account in the bar", () => {
  it.each([
    ["a book, where several people read", [SARA, OMAR], true],
    ["a person, where one reads alone", [SARA], false],
    ["a person, while the account has no name", [{ ...SARA, name: "" }, OMAR], false],
  ])("is %s", async (_what, profiles, book) => {
    answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, profiles } });
    render(<TestProviders><AccountProvider><App /></AccountProvider></TestProviders>);
    const button = await screen.findByRole("button", { name: /your account/i });
    expect(button.querySelector(".accountbook") !== null).toBe(book);
    expect(button.querySelector("svg")).not.toBeNull();
  });
});

describe("finishing the set-up of OneShelf", () => {
  it.each([["asks a manager", "first", 1], ["asks nobody else, who would be refused", OMAR.id, 0]] as const)("%s", async (_what, current, times) => {
    answers["GET /api/profiles"] = () => ({ body: { ...PROFILES, current } });
    answers["GET /api/home?feeds=false"] = () => ({ body: { hero: null, continue_reading: [], new_chapters: [], trending: [], latest: [], recently_added: [] } });
    render(<TestProviders><AccountProvider><App /></AccountProvider></TestProviders>);
    await screen.findByRole("heading", { name: "What would you like to read?" });   // home stands
    expect(sent("GET /api/first-run")).toHaveLength(times);
  });
});

describe("when OneShelf cannot be reached at the start", () => {
  it("says so, and comes in when it is asked again", async () => {
    const user = userEvent.setup();
    answers["GET /api/profiles"] = () => Promise.reject(new TypeError("Failed to fetch"));
    open("ar");
    const again = await screen.findByRole("button", { name: /حاول|أعد/ });
    answers["GET /api/profiles"] = () => ({ body: PROFILES });
    await user.click(again);
    expect(await screen.findByRole("heading", { name: "Sara" })).toBeInTheDocument();
  });
});
