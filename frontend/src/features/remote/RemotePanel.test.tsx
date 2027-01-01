/** Master §28, §32.14: remote access set up from a trusted device, in plain words. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NetworksPanel } from "@/features/settings/AdvancedSettingsPanel";
import { RemotePanel } from "./RemotePanel";
import { renderWithProviders } from "@/test/render";
import { del, get, mockApi, post } from "@/test/http";

const UNSET = {
  canonical_hostname: null, remote_enabled: false, passkeys: [], sessions: [],
  recovery: { configured: false, created_at: null, last_used_at: null },
  access: "lan", network: { trusted_networks: ["192.168.1.0/24"], trusted_proxies: [], gateway_warning: null },
  session_lifetimes: ["7d", "30d", "90d", "1y", "manual"],
};

const READY = {
  ...UNSET,
  canonical_hostname: "oneshelf.example.net",
  remote_enabled: true,
  passkeys: [{ credential_id: "c1", label: "Phone", created_at: "2026-09-18T09:00:00+00:00",
               last_used_at: null, backed_up: true }],
  sessions: [{ id: "s1", label: "Firefox on Linux", created_at: "2026-09-18T09:00:00+00:00",
               last_active_at: "2026-09-18T10:00:00+00:00", expires_at: "2026-10-18T09:00:00+00:00",
               current: false }],
  recovery: { configured: true, created_at: "2026-09-18T09:00:00+00:00", last_used_at: null },
};

afterEach(() => vi.unstubAllGlobals());

describe("Remote access", () => {
  it("says who may change it when the answer holds only what anyone may know", async () => {
    mockApi([get("/api/auth/state", { access: "lan" })]);
    renderWithProviders(<><RemotePanel /><NetworksPanel /></>);
    await waitFor(() => expect(screen.getAllByText(/account manager/i)).toHaveLength(2));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("says it is not set up, and what that means", async () => {
    mockApi([get("/api/auth/state", UNSET)]);
    renderWithProviders(<RemotePanel />);
    expect(await screen.findByText(/not set up/i)).toBeInTheDocument();
    expect(screen.getByText(/at home only/i)).toBeInTheDocument();
  });

  it.each([["not set up", UNSET, "Save the name"], ["set up", READY, "Remove Phone"]] as const)("does not promise a way in from outside when it is %s, and hides nothing", async (_name, state, still) => {
    mockApi([get("/api/auth/state", state)]);
    renderWithProviders(<RemotePanel />);
    expect(await screen.findByText(/signing in from outside is not ready in this version/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: still })).toBeInTheDocument();
    expect(screen.queryByText(/lets you in from outside/i)).toBeNull();
  });

  it.each([["en", /came from one address, \u2068192\.168\.1\.1\u2069/], ["ar", /من عنوان واحد هو \u2068192\.168\.1\.1\u2069/]] as const)(
    "warns in %s when everybody comes from one address", async (language, words) => {
      const network = { ...UNSET.network, gateway_warning: { address: "192.168.1.1", message: "Every device reaching OneShelf" } };
      mockApi([get("/api/auth/state", { ...UNSET, network })]);
      renderWithProviders(<><RemotePanel /><NetworksPanel /></>, { language });
      await waitFor(() => expect(screen.getAllByText(words)).toHaveLength(2));
      expect(screen.queryByText(/Every device reaching OneShelf/)).toBeNull();
    });

  it("takes the canonical hostname before offering a passkey", async () => {
    const calls = mockApi([get("/api/auth/state", UNSET),
                           post("/api/auth/hostname", { hostname: "oneshelf.example.net" })]);
    const user = userEvent.setup();
    renderWithProviders(<RemotePanel />);
    await screen.findByText(/not set up/i);

    expect(screen.queryByRole("button", { name: "Add a passkey" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /name on the internet/i }), "oneshelf.example.net");
    await user.click(screen.getByRole("button", { name: "Save the name" }));
    expect(calls.some((c) => c.url === "/api/auth/hostname")).toBe(true);
  });

  it("shows passkeys, sessions and the recovery code state once remote is on", async () => {
    mockApi([get("/api/auth/state", READY)]);
    renderWithProviders(<RemotePanel />);

    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(screen.getByText("Firefox on Linux")).toBeInTheDocument();
    expect(screen.getByText(/cannot show it again/i)).toBeInTheDocument();
    expect(screen.queryByText(/[A-Z2-9]{5}-[A-Z2-9]{5}/)).not.toBeInTheDocument();   // never shown again
  });

  it("revokes a session and removes a passkey through the library", async () => {
    const calls = mockApi([get("/api/auth/state", READY), del("/api/auth/sessions/s1", { revoked: true }),
                           del("/api/auth/passkeys/c1", { removed: true })]);
    const user = userEvent.setup();
    renderWithProviders(<RemotePanel />);
    await screen.findByText("Phone");

    await user.click(screen.getByRole("button", { name: /Sign out Firefox/ }));
    await user.click(screen.getByRole("button", { name: "Remove Phone" }));
    expect(calls.some((c) => c.url === "/api/auth/passkeys/c1")).toBe(false);      // asked first: it cannot be undone
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/auth/sessions/s1")).toBe(true);
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/auth/passkeys/c1")).toBe(true);
  });

  it("shows a new recovery code once, and says the old one stopped working", async () => {
    mockApi([get("/api/auth/state", READY),
             post("/api/auth/recovery/regenerate", { recovery_code: "ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2" })]);
    const user = userEvent.setup();
    renderWithProviders(<RemotePanel />);
    await screen.findByText("Phone");

    await user.click(screen.getByRole("button", { name: "Make a new code" }));
    const question = screen.getByRole("dialog");
    expect(question).toHaveTextContent(/code you have now stops working/i);
    await user.click(within(question).getByRole("button", { name: "Make a new code" }));
    expect(await screen.findByText("ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2")).toBeInTheDocument();
    expect(screen.getByText(/you see it only now/i)).toBeInTheDocument();
  });

  it("explains exactly what LAN recovery resets before doing it", async () => {
    const calls = mockApi([get("/api/auth/state", READY),
                           post("/api/auth/lan-recovery", { passkeys_removed: 1, sessions_revoked: 1,
                                                            message: "This resets remote Web UI authentication only." })]);
    const user = userEvent.setup();
    renderWithProviders(<RemotePanel />);
    await screen.findByText("Phone");

    await user.click(screen.getByRole("button", { name: "Start over" }));
    const dialog = await screen.findByRole("dialog", { name: /start over with access/i });
    expect(dialog).toHaveTextContent(/every passkey goes/i);
    expect(dialog).toHaveTextContent(/library and everybody's reading stay/i);

    await user.click(within(dialog).getByRole("button", { name: "Start over" }));
    expect(calls.some((c) => c.url === "/api/auth/lan-recovery")).toBe(true);
  });
});
