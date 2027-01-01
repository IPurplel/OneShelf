/** Setting up a new OneShelf: two questions on one page, never a gate, and nobody locks themselves out unawares. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { get, mockApi, post } from "@/test/http";
import { renderApp, renderWithProviders } from "@/test/render";
import { FirstRunScreen } from "./FirstRunScreen";

const FOLDER = { id: "r1", name: "Library", path: "/content", default: true };
const PENDING = {
  state: "pending", access_mode: null, storage: [] as object[], remote: { canonical_hostname: null as string | null, passkey_registered: false },
  network: { trusted_networks: [] as string[], trusted_proxies: [], gateway_warning: null }, sources_installed: 0, completed_at: null,
};
const WITH_FOLDER = { ...PENDING, storage: [FOLDER] };
const sent = (calls: ReturnType<typeof mockApi>) => calls.filter((call) => call.method === "POST").map((call) => [call.url.replace("/api/first-run/", ""), call.body]);
const finish = () => screen.getByRole("button", { name: "Finish" });
const choose = (user: ReturnType<typeof userEvent.setup>, name: RegExp) => user.click(screen.getByRole("radio", { name }));

afterEach(() => vi.unstubAllGlobals());

describe("Setting up", () => {
  it("asks for a folder and for who can reach it, and sends both in that order", async () => {
    const calls = mockApi([get("/api/first-run", PENDING), post("/api/first-run/storage", FOLDER),
      post("/api/first-run/access-mode", { ...WITH_FOLDER, access_mode: "local" }), post("/api/first-run/finish", {})]);
    const user = userEvent.setup();
    renderApp({ route: "/first-run" });
    await user.type(await screen.findByRole("textbox", { name: /^folder/i }), "/library");
    expect(within(screen.getByRole("radiogroup")).getAllByRole("radio").map((radio) => radio.getAttribute("value"))).toEqual(["local", "lan"]);      // nobody can sign in from outside yet
    await user.click(finish());
    await vi.waitFor(() => expect(sent(calls)).toEqual([["storage", { name: "Library", path: "/library" }], ["access-mode", { mode: "local" }], ["finish", undefined]]));
    expect(screen.queryByRole("heading", { name: "Set up OneShelf" })).toBeNull();      // and on to the library
  });

  it("does not ask where to keep books when the library already has its folder", async () => {
    // A container starts with /content chosen (asked for 2026-11-24): nothing to pick inside a container.
    const calls = mockApi([get("/api/first-run", WITH_FOLDER), post("/api/first-run/access-mode", WITH_FOLDER), post("/api/first-run/finish", {})]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByText("/content")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(finish());
    await vi.waitFor(() => expect(sent(calls).map(([part]) => part)).toEqual(["access-mode", "finish"]));
  });

  it("fills in the home network it found, so that an ordinary installation is one press, and nobody types numbers", async () => {
    const calls = mockApi([get("/api/first-run", { ...WITH_FOLDER, network: { ...PENDING.network, home_networks: ["192.168.8.0/24"] } }),
      post("/api/first-run/access-mode", WITH_FOLDER), post("/api/first-run/finish", {})]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByRole("radio", { name: /devices at home/i })).toBeChecked();
    expect(screen.queryByText(/192\.168/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(finish());
    await vi.waitFor(() => expect(sent(calls)).toEqual([["access-mode", { mode: "lan", trusted_networks: ["192.168.8.0/24"] }], ["finish", undefined]]));
  });

  it("leaves it to the person: this computer only is one press, and then no network is sent", async () => {
    const calls = mockApi([get("/api/first-run", { ...WITH_FOLDER, network: { ...PENDING.network, home_networks: ["192.168.8.0/24"] } }),
      post("/api/first-run/access-mode", WITH_FOLDER), post("/api/first-run/finish", {})]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    await screen.findByRole("radio", { name: /devices at home/i });
    await choose(user, /this computer only/i);
    await user.click(finish());
    await vi.waitFor(() => expect(sent(calls)[0]).toEqual(["access-mode", { mode: "local" }]));
  });

  it.each([["en", "Still missing: a folder for the books."], ["ar", "بقي: مجلد للكتب."]] as const)("says beside the button what is missing (%s)", async (language, words) => {
    mockApi([get("/api/first-run", PENDING)]);
    renderWithProviders(<FirstRunScreen />, { language });
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it("begins the search for a folder at places people know, and finds the way back there", async () => {
    mockApi([get("/api/first-run", PENDING),
      { match: (url) => url === "/api/storage/browse?path=", payload: { parent: null, entries: [{ kind: "disk", name: "Big disk", path: "/mnt/big" }, { kind: "home", name: "sara", path: "/home/sara" }, { kind: "all", name: "/", path: "/" }] } },
      { match: (url) => url.startsWith("/api/storage/browse"), payload: { parent: "/mnt", current: "/mnt/big", entries: [{ name: "Manga", path: "/mnt/big/Manga" }] } }]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    await user.click(await screen.findByRole("button", { name: "Look for a folder" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByRole("button", { name: /home folder/i })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: /everything on this computer/i })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Use this folder" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: /big disk/i }));
    expect(await dialog.findByRole("button", { name: "Manga" })).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Back to the start" }));
    expect(await dialog.findByRole("button", { name: /home folder/i })).toBeInTheDocument();
  });

  it("still lets somebody add another folder from there", async () => {
    mockApi([get("/api/first-run", WITH_FOLDER)]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    await user.click(await screen.findByRole("button", { name: "Add another folder" }));
    expect(screen.getByRole("textbox", { name: /^folder/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep the folder there is" }));
    expect(screen.getByText("/content")).toBeInTheDocument();
  });

  it("says a refusal beside what was refused, and adds the folder once however often it is tried", async () => {
    const calls = mockApi([get("/api/first-run", PENDING), post("/api/first-run/storage", FOLDER),
      post("/api/first-run/access-mode", { error: { code: "INVALID_NETWORK", message: "That is not a network." } }, 422)]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    await user.type(await screen.findByRole("textbox", { name: /^folder/i }), "/library");
    await choose(user, /devices at home/i);
    expect(finish()).toBeDisabled();                          // without a network nothing could reach it
    expect(finish()).toHaveAccessibleDescription("Still missing: the numbers of your home network.");
    expect(screen.getByText(/could not tell which network is yours/i)).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /numbers of the home network/i }), "home");
    await user.click(finish());
    expect(await screen.findByText(/use a form like 192.168.1.0\/24/i)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /numbers of the home network/i })).toHaveAttribute("aria-invalid", "true");
    await user.click(finish());
    await vi.waitFor(() => expect(sent(calls).filter(([part]) => part === "access-mode")).toHaveLength(2));
    expect(sent(calls).filter(([part]) => part === "storage")).toHaveLength(1);
    expect(sent(calls).some(([part]) => part === "finish")).toBe(false);
  });

  it("keeps access from outside where it was chosen before, and asks for a passkey before it is done", async () => {
    const remote = { ...WITH_FOLDER, access_mode: "remote", remote: { canonical_hostname: "shelf.example.net", passkey_registered: false } };
    const calls = mockApi([get("/api/first-run", remote), post("/api/first-run/access-mode", remote)]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByRole("radio", { name: /anywhere.*not ready in this version/i })).toBeChecked();
    expect(screen.getByRole("textbox", { name: /name on the internet/i })).toHaveValue("shelf.example.net");
    await user.click(finish());
    expect(await screen.findByRole("link", { name: "Add a passkey" })).toHaveAttribute("href", "/settings/advanced#remote");
    expect(sent(calls)).toEqual([["access-mode", { mode: "remote", canonical_hostname: "shelf.example.net" }]]);
  });

  it("does not let somebody on another device close the door behind them unawares", async () => {
    vi.stubGlobal("location", { ...window.location, hostname: "192.168.1.20" });
    mockApi([get("/api/first-run", { ...WITH_FOLDER, network: { ...PENDING.network, trusted_networks: ["192.168.1.0/24"] } })]);
    const user = userEvent.setup();
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByRole("radio", { name: /devices at home/i })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Numbers of the home network" }));
    expect(screen.getByRole("textbox", { name: /numbers of the home network/i })).toHaveValue("192.168.1.0/24");
    await choose(user, /this computer only/i);
    expect(screen.getByText(/it will stop opening there/i)).toBeInTheDocument();
  });

  it("tells that sources are there already, and that none is needed", async () => {
    mockApi([get("/api/first-run", { ...WITH_FOLDER, sources_installed: 8 })]);
    const { unmount } = renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByText(/8 sources are ready to use/i)).toBeInTheDocument();
    unmount();
    mockApi([get("/api/first-run", WITH_FOLDER)]);
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByText(/your own files need none/i)).toBeInTheDocument();
  });

  it("is never a gate: the library is one press away", async () => {
    mockApi([get("/api/first-run", PENDING)]);
    renderWithProviders(<FirstRunScreen />);
    expect(await screen.findByRole("link", { name: "Not now" })).toHaveAttribute("href", "/");
  });

  it("is for account managers, and asks nothing for anybody else", async () => {
    const calls = mockApi([get("/api/first-run", PENDING), get("/api/profiles", { current: "b", profiles: [{ id: "a", name: "Omar", is_manager: true }, { id: "b", name: "Lina", is_manager: false }], setup_required: false })]);
    renderWithProviders(<AccountProvider><FirstRunScreen /></AccountProvider>);
    expect(await screen.findByText(/account manager/i)).toBeInTheDocument();
    expect(calls.some((call) => call.url === "/api/first-run")).toBe(false);
  });
});
