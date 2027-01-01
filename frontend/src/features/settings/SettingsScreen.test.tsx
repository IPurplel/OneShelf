/** Settings in groups: what belongs together stands together, and nobody sees what they may not change. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { App } from "@/app/App";
import { chosenForAll } from "@/features/reader/settings";
import { TestProviders } from "@/test/providers";
import { navigate, renderApp } from "@/test/render";
import { del, get, mockApi, post } from "@/test/http";
import { setViewport } from "@/test/viewport";

const AUTH = { canonical_hostname: null, passkeys: [], sessions: [], recovery: { configured: false },
               access: "loopback", network: { trusted_networks: ["192.168.1.0/24"], gateway_warning: null } };
const READER = { auto_mark_read_threshold: 0.97, remember_per_work: true, preload_next: 15, preload_previous: 4 };
const DOWNLOADS = { auto_download: { enabled: false, mode: "current", read_ahead: 5 }, keep_partial_on_cancel: false,
                    extraction: { method: null, mode: "preferred_ask" } };
const DIAGNOSTICS = { entries: 42, size_bytes: 1_200_000, max_bytes: 104857600, max_age_days: 7 };
const STORAGE = { roots: [{ id: "r1", name: "Library", path: "/library", available: true, reason: null, free: 1e10, total: 2e10, reserve: 5e8, is_default: true }] };
const ALL = [get("/api/auth/state", AUTH), get("/api/storage", STORAGE), get("/api/sources", { sources: [] }), get("/api/reader/settings", READER),
             get("/api/downloads/settings", DOWNLOADS), get("/api/notifications/settings", { source_recovered: false }), get("/api/diagnostics", DIAGNOSTICS),
             get("/api/backups", { backups: [], due: false, location_warning: null })];
const at = (group: string) => renderApp({ route: `/settings/${group}` });
const groups = () => within(screen.getByRole("navigation", { name: "Settings" })).getAllByRole("link").filter((link) => link.closest("li")).map((link) => link.textContent);
const EVERYTHING = ["Look and language", "Reading", "Notifications", "Downloads and storage", "Sources", "Backup", "Advanced"];

beforeEach(() => void mockApi(ALL));
afterEach(() => vi.unstubAllGlobals());

it("keeps only what was chosen for reading, and can leave layout and direction to each kind again", async () => {
  at("reader");
  expect(await screen.findByText(/suit each kind by themselves/)).toBeInTheDocument();
  const layout = screen.getByRole("radiogroup", { name: "Pages" });
  for (const one of within(layout).getAllByRole("radio")) expect(one).not.toBeChecked();
  await userEvent.click(within(layout).getAllByRole("radio")[0]!);
  expect(chosenForAll()).toEqual({ mode: "single" });
  await userEvent.click(screen.getByRole("button", { name: "Let each kind open its own way" }));
  expect(chosenForAll()).toEqual({});
  expect(screen.getByText(/suit each kind by themselves/)).toBeInTheDocument();
});

describe("The groups of the settings", () => {
  it("stand beside what they hold on a desk, and say which one is open", async () => {
    renderApp({ route: "/settings" });
    expect(await screen.findByRole("heading", { level: 1, name: "Look and language" })).toBeInTheDocument();
    expect(groups()).toEqual(EVERYTHING);
    await userEvent.click(screen.getByRole("link", { name: "Reading" }));
    expect(screen.getByRole("heading", { level: 1, name: "Reading" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reading" })).toHaveAttribute("aria-current", "page");
    act(() => void navigate(-1));
    expect(await screen.findByRole("heading", { level: 1, name: "Look and language" })).toBeInTheDocument();
  });

  it("are a list in the hand, and each opens as a page with a way back", async () => {
    setViewport("mobile");
    renderApp({ route: "/settings" });
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^Notifications/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  });

  it.each([["storage", "Downloads and storage"], ["developer", "Add sources"], ["nonsense", "Look and language"], ["sources", "Sources"], ["remote", "Advanced"]])(
    "still open at the old address /settings/%s", async (section, title) => {
      renderApp({ route: `/settings/${section}` });
      expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    });

  it.each(["general", "reader", "notifications", "downloads", "backup", "advanced"])("all hold something: %s", async (group) => {
    at(group);
    await waitFor(() => expect(screen.getAllByRole("region").length).toBeGreaterThan(0));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("show somebody who manages nothing only what is their own", async () => {
    mockApi([...ALL, get("/api/profiles", { profiles: [
      { id: "first", name: "Sara", icon: "book", color: "pine", is_manager: true, is_protected: true },
      { id: "p2", name: "Omar", icon: "book", color: "sea", is_manager: false, is_protected: false }],
      current: "p2", setup_required: false, can_create: true, manager_password_required: false, limit: 12 })]);
    render(<TestProviders route="/settings/downloads"><AccountProvider><App /></AccountProvider></TestProviders>);
    expect(await screen.findByRole("switch", { name: "Download what I read" })).toBeInTheDocument();
    expect(groups()).toEqual(["Look and language", "Reading", "Notifications", "Downloads and storage"]);
    expect(screen.getByRole("region", { name: "Add your own file" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Where files are kept" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "For everyone at home" })).not.toBeInTheDocument();
  });
});

describe("What can be set", () => {
  it("keeps the number of pages loaded ahead folded away, and writes it when the field is left", async () => {
    const calls = mockApi([...ALL, post("/api/reader/settings", { ...READER, preload_next: 9 })]);
    const user = userEvent.setup();
    at("reader");
    await user.click(await screen.findByRole("button", { name: "Pages loaded ahead" }));
    const ahead = screen.getByRole("spinbutton", { name: "Pages ahead" });
    await user.clear(ahead);
    await user.type(ahead, "9");
    await user.tab();
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ preload_next: 9 });
  });

  it("downloads nothing while reading until it is asked to", async () => {
    const calls = mockApi([...ALL, post("/api/downloads/settings", DOWNLOADS)]);
    at("downloads");
    const toggle = await screen.findByRole("switch", { name: "Download what I read" });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("radiogroup", { name: "How far" })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ auto_download: { enabled: true } });
  });

  it("says that a source works again only when asked to", async () => {
    const calls = mockApi([...ALL, post("/api/notifications/settings", { source_recovered: true })]);
    at("notifications");
    const toggle = await screen.findByRole("switch", { name: "Say when a source works again" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ source_recovered: true });
  });

  it("says how much is written down about problems, and deletes it after asking", async () => {
    const calls = mockApi([...ALL, del("/api/diagnostics", { cleared: 42 })]);
    const user = userEvent.setup();
    at("advanced");
    const notes = await screen.findByRole("region", { name: "Notes about problems" });
    expect(await within(notes).findByText(/42 notes.*1\.1 MB.*7 days/)).toBeInTheDocument();
    expect(notes).toHaveTextContent(/stay on this computer/i);
    await user.click(within(notes).getByRole("button", { name: "Delete the notes" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete the notes" }));
    expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/diagnostics")).toBe(true);
  });

  it("keeps the networks as they were written when the library refuses them", async () => {
    mockApi([...ALL, post("/api/auth/networks", { error: { message: "That is not a network." } }, 422)]);
    const user = userEvent.setup();
    at("advanced");
    await user.click(await screen.findByRole("button", { name: "Numbers of the home network" }));
    const field = screen.getByRole("textbox", { name: "Numbers of the home network" });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(field, "x");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("That is not a network.")).toBeInTheDocument();
    expect(field).toHaveValue("192.168.1.0/24x");
    expect(field).toHaveAttribute("aria-invalid", "true");
  });
});

describe("Devices at home", () => {
  it("are let in by one press, without anybody reading a number", async () => {
    const calls = mockApi([get("/api/auth/state", { ...AUTH, network: { ...AUTH.network, trusted_networks: [], home_networks: ["192.168.8.0/24"] } }), ...ALL, post("/api/auth/networks", {})]);
    at("advanced");
    expect(await screen.findByText(/only the computer OneShelf runs on can open it now/i)).toBeInTheDocument();
    expect(screen.queryByText(/192\.168/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Let devices at home in" }));
    expect(calls.find((call) => call.url === "/api/auth/networks")?.body).toEqual({ trusted_networks: ["192.168.8.0/24"] });
  });

  it("are not offered again once their network is in the list", async () => {
    mockApi([get("/api/auth/state", { ...AUTH, network: { ...AUTH.network, home_networks: ["192.168.1.0/24"] } }), ...ALL]);
    at("advanced");
    expect(await screen.findByRole("button", { name: "Numbers of the home network" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Let devices at home in" })).toBeNull();
  });
});

describe("Access from outside", () => {
  it("stands at the end of the advanced settings, says it is not ready, and is folded away", async () => {
    at("advanced");
    const outside = await screen.findByRole("region", { name: "Access from outside" });
    expect(outside).toHaveTextContent(/not ready in this version/i);
    expect(screen.getAllByRole("region").at(-1)).toBe(outside);
    expect(screen.queryByRole("textbox", { name: /name on the internet/i })).toBeNull();
    await userEvent.click(within(outside).getByRole("button", { name: "Address and passkeys" }));
    expect(await screen.findByRole("textbox", { name: /name on the internet/i })).toBeInTheDocument();
  });
  it("is open for somebody who was sent there", async () => {
    renderApp({ route: "/settings/advanced#remote" });
    expect(await screen.findByRole("textbox", { name: /name on the internet/i })).toBeInTheDocument();
  });
});

describe("When a setting cannot be saved", () => {
  it.each(["", "0", "21", "2.5"])("does not send %j as chapters ahead", async (value) => {
    const calls = mockApi([get("/api/downloads/settings", { ...DOWNLOADS, auto_download: { enabled: true, mode: "read_ahead", read_ahead: 5 } }), ...ALL]);
    const user = userEvent.setup();
    at("downloads");
    const input = await screen.findByRole("spinbutton", { name: "Chapters ahead" });
    await user.clear(input);
    if (value) await user.type(input, value);
    await user.tab();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  const threshold = async () => { at("reader"); return screen.findByRole("spinbutton", { name: /counts as read/i }); };

  it.each(["101", "49", "", "97.5"])("does not send %j percent", async (value) => {
    const calls = mockApi(ALL);
    const user = userEvent.setup();
    const field = await threshold();
    await user.clear(field);
    if (value) await user.type(field, value);
    await user.tab();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("keeps a refused number in view, says it is not saved, and tries again", async () => {
    let refuse = true;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method !== "POST" ? Response.json(READER)
      : refuse ? Response.json({ error: { message: "Disk unavailable" } }, { status: 503 }) : Response.json({ ...READER, auto_mark_read_threshold: 0.9 })));
    const user = userEvent.setup();
    const field = await threshold();
    await user.clear(field); await user.type(field, "90"); await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent(/not saved.*Disk unavailable/i);
    expect(field).toHaveValue(90);
    refuse = false;
    await user.click(screen.getByRole("button", { name: /^try again$/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(field).toHaveValue(90);
  });

  it("does not send two changes over each other", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(Response.json(READER))));
    const user = userEvent.setup();
    const field = await threshold();
    await user.clear(field); await user.type(field, "90"); await user.tab();
    expect(screen.getByRole("switch", { name: /remember/i })).toBeDisabled();
    await act(async () => finish(Response.json(READER)));
    expect(screen.getByRole("switch", { name: /remember/i })).toBeEnabled();
  });

  it("offers another try when the settings did not come", async () => {
    let failed = true;
    vi.stubGlobal("fetch", vi.fn(async () => failed ? Response.json({ error: { message: "Service unavailable" } }, { status: 503 }) : Response.json({ source_recovered: false })));
    at("notifications");
    expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
    failed = false;
    await userEvent.click(screen.getByRole("button", { name: /^try again$/i }));
    expect(await screen.findByRole("switch")).toBeInTheDocument();
  });
});
