/** Making, changing and ending accounts, by what a person sees and presses. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAccount } from "@/api/account";
import { AccountProvider } from "@/app/accounts";
import { App } from "@/app/App";
import { page } from "@/lib/page";
import { TestProviders } from "@/test/providers";

type Person = { id: string; name: string; icon: string; color: string; is_manager: boolean; is_protected: boolean };
const SARA: Person = { id: "first", name: "Sara", icon: "cat", color: "violet", is_manager: true, is_protected: true };
const OMAR: Person = { id: "p2", name: "عمر", icon: "moon", color: "sea", is_manager: false, is_protected: true };
const GOALS = { books: { year: 2027, goal: null, finished: 0, expected_by_now: null, ahead: null },
                streak: { current: 0, longest: 0, read_today: false, last_7: Array(7).fill(false) } };

type Answer = { status?: number; body?: unknown };
let people: Person[], state: { current: string | null; setup_required: boolean; can_create: boolean; manager_password_required: boolean };
let answers: Record<string, (body: any) => Answer>;
let sent: { what: string; body: any }[];
const refuse = (status: number, code: string, more = {}) => ({ status, body: { error: { code, message: code, ...more } } });
const bodies = (what: string) => sent.filter((call) => call.what === what).map((call) => call.body);

beforeEach(() => {
  people = [SARA, OMAR];
  state = { current: "first", setup_required: false, can_create: true, manager_password_required: false };
  sent = [];
  answers = {
    "GET /api/profiles": () => ({ body: { profiles: people, ...state, limit: 12 } }),
    "GET /api/profiles/settings": () => ({ body: { open_sign_up: true } }),
    "GET /api/goals": () => ({ body: GOALS }),
    "GET /api/downloads": () => ({ body: { batches: [] } }),
    "GET /api/home": () => ({ body: { recently_added: [{}] } }),
  };
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const what = `${init.method ?? "GET"} ${input.split("?")[0]}`;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    sent.push({ what, body });
    const { status = 200, body: answer = {} } = (answers[what] ?? (() => refuse(404, "NOT_FOUND")))(body);
    return new Response(JSON.stringify(answer), { status });
  }));
  vi.spyOn(page, "reload").mockImplementation(() => {});
  vi.spyOn(page, "goHome").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setAccount(null); });

const open = (route = "/me", language: "en" | "ar" = "en") => render(
  <TestProviders route={route} language={language}><AccountProvider><App /></AccountProvider></TestProviders>);

describe("the first start after the update", () => {
  const unnamed = { ...SARA, name: "", icon: "book", color: "pine", is_protected: false };
  beforeEach(() => { people = [unnamed]; state = { ...state, setup_required: true }; });

  it("gives the first account a name and a book, with a password only if it is wanted, and then goes on", async () => {
    const user = userEvent.setup();
    answers["POST /api/profiles/setup"] = () => { people = [{ ...unnamed, name: "Sara" }]; state.setup_required = false; return { body: {} }; };
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Everyone can now have their own shelf" })).toBeInTheDocument();
    expect(screen.getByText(/stay as they are/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), " Sara ");
    await user.click(screen.getByRole("radio", { name: "Violet" }));
    await user.click(screen.getByRole("radio", { name: "Cat" }));
    await user.click(screen.getByRole("switch", { name: "Ask for a password" }));
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save and go on" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sara" })).toBeInTheDocument();
    expect(bodies("POST /api/profiles/setup")).toEqual([{ name: "Sara", icon: "cat", color: "violet", remember: true }]);
  });

  it("welcomes somebody whose library is still empty in other words", async () => {
    answers["GET /api/home"] = () => ({ body: { recently_added: [] } });
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Welcome to OneShelf" })).toBeInTheDocument();
  });

  it("can be put off: everything works as before, it is not asked again here, and the account page still offers it", async () => {
    const user = userEvent.setup();
    const first = open();
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    expect(await screen.findByRole("button", { name: "Name your account" })).toBeInTheDocument();
    first.unmount();
    open();
    await user.click(await screen.findByRole("button", { name: "Name your account" }));
    expect(await screen.findByRole("dialog", { name: "Name your account" })).toBeInTheDocument();
  });

  it("is not shown to somebody the library would refuse", async () => {
    people = [{ ...unnamed, is_manager: false }];
    open();
    expect(await screen.findByRole("heading", { name: "My reading" })).toBeInTheDocument();
    expect(screen.queryByText("Name your account")).not.toBeInTheDocument();
  });

  it("never stands over a book that was opened by its address", async () => {
    window.history.replaceState(null, "", "/read/abc");
    open();
    expect(await screen.findByRole("heading", { name: "My reading" })).toBeInTheDocument();
  });
});

describe("a new account at Who is reading?", () => {
  beforeEach(() => { state.current = null; });

  it("is made with a password, starts with a book nobody has, and is open at once", async () => {
    const user = userEvent.setup();
    answers["POST /api/profiles"] = (body) => { people = [...people, { ...body, id: "p3", is_manager: false, is_protected: true }]; state.current = "p3"; return { status: 201, body: {} }; };
    open();
    await user.click(await screen.findByRole("button", { name: "New account" }));
    await user.type(await screen.findByLabelText("Name"), "Lina");
    await user.type(screen.getByLabelText("Password"), "secret1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Lina" })).toBeInTheDocument();
    expect(bodies("POST /api/profiles")).toEqual([{ name: "Lina", icon: "book", color: "pine", password: "secret1", remember: true }]);
  });

  it("says a taken name under the name, and keeps everything that was written", async () => {
    const user = userEvent.setup();
    answers["POST /api/profiles"] = () => refuse(409, "NAME_TAKEN");
    open();
    await user.click(await screen.findByRole("button", { name: "New account" }));
    const name = await screen.findByLabelText("Name");
    await user.type(name, "sara");
    await user.type(screen.getByLabelText("Password"), "secret1{Enter}");
    expect(await screen.findByText(/already has this name/i)).toBeInTheDocument();
    expect(name).toHaveAccessibleDescription(/already has this name/i);
    expect(name).toHaveFocus();
    expect(screen.getByLabelText("Password")).toHaveValue("secret1");
  });

  it("is not offered where only a manager adds people, and the page says who can", async () => {
    state.can_create = false;
    open();
    expect(await screen.findByText(/ask .*Sara.* to make an account for you/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New account" })).not.toBeInTheDocument();
  });

  it("says whom to ask for a forgotten password, and to the only manager that it takes the computer itself", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "عمر" }));
    expect(screen.getByText(/forgot your password\? ask .*Sara.* to set a new one/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sara" }));
    expect(screen.getByText(/takes the computer OneShelf runs on.*docs\/operations\.md.*Accounts/i)).toBeInTheDocument();
    expect(screen.queryByText(/ask .*Sara/i)).toBeNull();
  });

  it("names the other manager to a manager who forgot theirs", async () => {
    const user = userEvent.setup();
    people = [SARA, { ...OMAR, is_manager: true }];
    open();
    await user.click(await screen.findByRole("button", { name: "Sara" }));
    expect(screen.getByText(/ask .*عمر.* to set a new one/i)).toBeInTheDocument();
  });

  it("sends people to the manager while that account is still open to everyone", async () => {
    const user = userEvent.setup();
    state.manager_password_required = true;
    open();
    await user.click(await screen.findByRole("button", { name: "New account" }));
    expect(await screen.findByText("The account manager needs a password first")).toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  });
});

describe("your own account", () => {
  it("changes its password with the one it has now, and says a wrong one under that field", async () => {
    const user = userEvent.setup();
    answers["PUT /api/profiles/first/password"] = (body) => (body.current_password === "right-1" ? { body: {} } : refuse(401, "WRONG_PASSWORD"));
    open();
    await user.click(await screen.findByRole("button", { name: "Change password" }));
    const now = await screen.findByLabelText("Your password now");
    expect(now).toHaveFocus();
    await user.type(now, "wrong-1");
    await user.type(screen.getByLabelText("New password"), "fresh-22");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/that is not the password/i)).toBeInTheDocument();
    expect(now).toHaveAttribute("aria-invalid", "true");
    await user.clear(now);
    await user.type(now, "right-1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(bodies("PUT /api/profiles/first/password").at(-1)).toEqual({ current_password: "right-1", new_password: "fresh-22" });
  });

  it("can drop its password only while that is allowed: not a manager among others", async () => {
    const user = userEvent.setup();
    const first = open();
    await user.click(await screen.findByRole("button", { name: "Change password" }));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Remove password" })).not.toBeInTheDocument();
    first.unmount();
    state.current = "p2";
    answers["DELETE /api/profiles/p2/password"] = () => ({ body: {} });
    open();
    await user.click(await screen.findByRole("button", { name: "Change password" }));
    await user.click(await screen.findByRole("button", { name: "Remove password" }));
    await user.type(screen.getByLabelText("Your password now"), "right-1");
    await user.click(screen.getByRole("button", { name: "Remove password" }));
    await waitFor(() => expect(bodies("DELETE /api/profiles/p2/password")).toEqual([{ current_password: "right-1" }]));
  });

  it("shows where it is open and closes it on another device", async () => {
    const user = userEvent.setup();
    let sessions = [{ id: "a", label: "Firefox · Android", created_at: "2026-12-01T10:00:00Z", last_active_at: "2026-12-30T10:00:00Z", current: false },
                    { id: "b", label: "Chrome · Linux", created_at: "2026-12-01T10:00:00Z", last_active_at: "2027-01-01T10:00:00Z", current: true }];
    answers["GET /api/profiles/sessions"] = () => ({ body: { sessions } });
    answers["DELETE /api/profiles/sessions/a"] = () => { sessions = sessions.slice(1); return { body: { revoked: true } }; };
    open();
    await user.click(await screen.findByRole("button", { name: "Signed-in devices" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect((await sheet.findAllByRole("listitem")).map((each) => each.textContent)[0]).toMatch(/^Chrome on Linux.*This device/);
    await user.click(sheet.getByRole("button", { name: "Sign out Firefox on Android" }));
    expect(await sheet.findByText("Only this device is signed in.")).toBeInTheDocument();
  });

  it("is deleted only after what goes with it has been counted out, and the page starts again", async () => {
    const user = userEvent.setup();
    state.current = "p2";
    answers["GET /api/profiles/p2/deletion-summary"] = () => ({ body: { works: 31, quotes: 1, notes: 0, shelves: 2 } });
    answers["DELETE /api/profiles/p2"] = () => ({ body: { deleted: true } });
    open();
    await user.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete your account?" }));
    expect((await dialog.findAllByRole("listitem")).map((each) => each.textContent)).toEqual(["31 works on the shelf, and the place in each", "1 quote", "2 shelves of their own"]);
    expect(dialog.getByText("Downloaded files stay in the library.")).toBeInTheDocument();
    await user.type(dialog.getByLabelText("Your password now"), "right-1");
    await user.click(dialog.getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(page.goHome).toHaveBeenCalled());
    expect(bodies("DELETE /api/profiles/p2")).toEqual([{ current_password: "right-1" }]);
  });

  it("is not offered for deletion while it is the only one that looks after the others", async () => {
    open();
    await screen.findByRole("button", { name: "Change password" });
    expect(screen.queryByRole("button", { name: "Delete account" })).not.toBeInTheDocument();
  });

  it("signs out when it is the only one with a password, and is never offered to leave without one", async () => {
    people = [SARA];
    const first = open();
    expect(await screen.findByRole("button", { name: "Sign out" })).toBeInTheDocument();
    first.unmount();
    people = [{ ...SARA, is_protected: false }];
    open();
    expect(await screen.findByRole("button", { name: "Set a password" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign out|switch account/i })).not.toBeInTheDocument();
  });
});

describe("people at home", () => {
  it("is for account managers only", async () => {
    state.current = "p2";
    open();
    await screen.findByRole("heading", { name: "My reading" });
    expect(screen.queryByText("People at home")).not.toBeInTheDocument();
    expect(bodies("GET /api/profiles/settings")).toEqual([]);
  });

  it("asks a manager living alone for a password before the first other person, and stays in their account", async () => {
    const user = userEvent.setup();
    people = [{ ...SARA, is_protected: false }];
    state.manager_password_required = true;
    answers["PUT /api/profiles/first/password"] = () => { people = [SARA]; state.manager_password_required = false; return { body: {} }; };
    answers["POST /api/profiles"] = (body) => { people = [SARA, { ...OMAR, name: body.name, is_protected: false }]; return { status: 201, body: {} }; };
    open();
    await user.click(await screen.findByRole("button", { name: "Add someone" }));
    await user.type(await screen.findByLabelText("New password"), "secret1");
    await user.click(screen.getByRole("button", { name: "Set password" }));
    await user.type(await screen.findByLabelText("Name"), "Lina");
    await user.click(screen.getByRole("switch", { name: "Ask for a password" }));
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Lina")).toBeInTheDocument();
    expect(bodies("POST /api/profiles")[0]).toMatchObject({ name: "Lina", stay: true });
    expect(bodies("POST /api/profiles")[0]).not.toHaveProperty("password");
    expect(screen.getByRole("heading", { level: 1, name: "Sara" })).toBeInTheDocument();
  });

  const choose = async (user: ReturnType<typeof userEvent.setup>, what: string) => {
    await user.click(await screen.findByRole("button", { name: "More for عمر" }));
    await user.click(await screen.findByRole("menuitem", { name: what }));
  };

  it("sets somebody a new password with the manager's own", async () => {
    const user = userEvent.setup();
    answers["PUT /api/profiles/p2/password"] = () => ({ body: {} });
    open();
    await choose(user, "Set a new password");
    await user.type(await screen.findByLabelText("Your own password"), "right-1");
    await user.type(screen.getByLabelText("New password"), "fresh-22");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies("PUT /api/profiles/p2/password")).toEqual([{ current_password: "right-1", new_password: "fresh-22" }]));
  });

  it("explains what a manager may do before making one, and why it was refused", async () => {
    const user = userEvent.setup();
    answers["PATCH /api/profiles/p2"] = () => refuse(409, "MANAGER_PASSWORD_REQUIRED");
    open();
    await choose(user, "Make account manager");
    const dialog = within(await screen.findByRole("dialog", { name: "Make عمر an account manager?" }));
    expect(dialog.getByText(/change and delete every account/i)).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Make account manager" }));
    expect(await dialog.findByText(/every account manager needs a password/i)).toBeInTheDocument();
    expect(bodies("PATCH /api/profiles/p2")).toEqual([{ is_manager: true }]);
  });

  it("asks for a password first for somebody who has none", async () => {
    const user = userEvent.setup();
    people = [SARA, { ...OMAR, is_protected: false }];
    open();
    await choose(user, "Make account manager");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("button", { name: "Make account manager" })).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Set a new password" }));
    expect(await screen.findByRole("dialog", { name: "New password for عمر" })).toBeInTheDocument();
  });

  it("decides whether anyone at home may join by themselves", async () => {
    const user = userEvent.setup();
    answers["PUT /api/profiles/settings"] = () => ({ body: { open_sign_up: false } });
    open();
    await user.click(await screen.findByRole("switch", { name: "Anyone at home can make an account" }));
    await waitFor(() => expect(bodies("PUT /api/profiles/settings")).toEqual([{ open_sign_up: false }]));
  });
});
