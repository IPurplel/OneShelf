/**
 * The published list, read against what is here: what is newer comes first, then what can be added; what is here already
 * is behind a press. Nothing is added or updated before its review, and the review is bound to the bytes that were read.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Toasts } from "@/components/Toast";
import { get, mockApi, post } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { RegistryPanel } from "./RegistryPanel";

const card = (over: Record<string, unknown>) => ({
  id: "oneshelf.tapas", name: "Tapas", version: "1.0.0", trust_label: "official", signed: false,
  effective_trust: "official", trust_basis: "first_party", api: "1.0", state: "installed", installed_version: "1.0.0",
  plugin_state: "active", channel: "bundled", installed_trust: "official", ...over,
});

const listing = (...plugins: Record<string, unknown>[]) => ({
  configured: true, location: "https://raw.githubusercontent.com/IPurplel/OneShelf/main/registry/index.json",
  plugins,
});

const REVIEW = {
  id: "oneshelf.tapas", name: "Tapas", version: "1.0.0", publisher: "OneShelf", description: "Tapas comics.",
  capabilities: ["work", "catalog", "reader"],
  permissions: ["network:cdn:us-a.tapas.io", "network:domain:tapas.io"],
  added_permissions: ["network:cdn:us-a.tapas.io", "network:domain:tapas.io"],
  tests_passed: true, test_cases: 5, test_failures: [], effective_trust: "official", claimed_trust: "official",
  signed: false, trust_basis: "first_party", sha256: "b".repeat(64), state: "available", installed_version: null, plugin_state: "uninstalled",
  channel: "bundled",
};

afterEach(() => vi.unstubAllGlobals());

/** Its line in the list; one that is here already stands behind "You have these". */
const cardFor = async (name: string) => {
  await screen.findByRole("group", { name: "Make the list shorter" });
  const have = screen.queryByRole("button", { name: /^You have these/ });
  if (have?.getAttribute("aria-expanded") === "false") await userEvent.click(have);
  return (await screen.findByText(name)).closest("li")!;
};
const show = (language?: "ar") => renderWithProviders(<><RegistryPanel /><Toasts /></>, { language });
const open = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(await cardFor(name)).getByRole("button"));
  return screen.findByRole("dialog", { name });
};

describe("The published list", () => {
  it("is shortened by kind, language and name", async () => {
    const free = { state: "available", installed_version: null };
    mockApi([get("/api/registry", listing(
      card({ ...free, id: "journal", name: "Arabic Journal · Journal · AR", category: "Journal", languages: ["AR"] }),
      card({ ...free, id: "manga", name: "MangaDex", category: "Manga", languages: ["EN", "JA"] }),
      card({ ...free, id: "books", name: "Arabic Books", category: "Books", languages: ["AR"] }),
      card({ ...free, id: "multi", name: "Multilingual Archive", category: "Books", languages: ["Multi"] }),
    ))]);
    const user = userEvent.setup();
    show();
    expect(await cardFor("Arabic Journal")).toHaveTextContent("Journal, Arabic");
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "Arabic (3)");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "Journal (1)");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    await user.type(screen.getByRole("searchbox"), "nothing");
    expect(screen.getByText("No source matches")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("puts what is newer first, then what can be added, and what is here behind a press", async () => {
    // Adding a source meant scanning every installed one for the few that could be added (asked 2026-11-09).
    mockApi([get("/api/registry", listing(
      card({ id: "a", name: "Alpha Comics" }),
      card({ id: "b", name: "Beta Comics", state: "available", installed_version: null, plugin_state: "uninstalled" }),
      card({ id: "c", name: "Gamma Books", state: "update_available", version: "1.1.0" }),
    ))]);
    show();
    await screen.findByText("Gamma Books");
    expect(screen.getAllByRole("listitem").map((each) => each.querySelector("bdi")!.textContent)).toEqual(["Gamma Books", "Beta Comics"]);
    expect(screen.getByRole("heading", { name: "Update (1)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "You can add (1)" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "You have these (1)" }));
    expect(screen.getByText("Alpha Comics")).toBeInTheDocument();
  });

  it("offers nothing for a source that is here", async () => {
    mockApi([get("/api/registry", listing(card({})))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByText("Official")).toBeInTheDocument();
    expect(within(tapas).queryByRole("button")).toBeNull();
  });

  it("offers a removed source again, and installs it only after its review, bound to the reviewed bytes", async () => {
    const calls = mockApi([
      get("/api/registry", listing(card({ state: "available", installed_version: null, plugin_state: "uninstalled" }))),
      post("/api/registry/review-package", REVIEW),
      post("/api/registry/install", { plugin_id: "oneshelf.tapas", version: "1.0.0", state: "active",
                                      added_permissions: REVIEW.permissions, auth_available: false, steps: [] }),
    ]);
    const user = userEvent.setup();
    show();

    const review = await open(user, "Tapas");
    expect(await within(review).findByText(/reach tapas\.io/i)).toBeInTheDocument();
    expect(await within(review).findByText(/5 tests passed/i)).toBeInTheDocument();
    expect(calls.some((c) => c.url === "/api/registry/install")).toBe(false);

    await user.click(within(review).getByRole("button", { name: "Add" }));
    const install = calls.find((c) => c.url === "/api/registry/install");
    expect(install?.body).toEqual({ plugin_id: "oneshelf.tapas", version: "1.0.0",
                                    approved_permissions: REVIEW.permissions, sha256: REVIEW.sha256 });
    expect(await screen.findByText("Tapas was added.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/registry").length).toBe(2);      // and the list says so
  });

  it("offers a newer version as an update and marks what it newly asks for", async () => {
    mockApi([
      get("/api/registry", listing(card({ id: "oneshelf.hindawi", name: "Hindawi", version: "1.1.0",
                                          state: "update_available", installed_version: "1.0.0" }))),
      post("/api/registry/review-package", { ...REVIEW, id: "oneshelf.hindawi", name: "Hindawi", version: "1.1.0",
        permissions: ["network:domain:hindawi.org", "network:domain:www.hindawi.org"],
        added_permissions: ["network:domain:www.hindawi.org"], state: "update_available",
        installed_version: "1.0.0", plugin_state: "active" }),
    ]);
    const user = userEvent.setup();
    show();

    const hindawi = await cardFor("Hindawi");
    expect(within(hindawi).getByText(/From .1\.0\.0. to .1\.1\.0./)).toBeInTheDocument();
    expect(within(hindawi).getByRole("button", { name: "Update: Hindawi" })).toHaveTextContent(/^Update$/);
    const review = await open(user, "Hindawi");
    const added = (await within(review).findByText(/reach www\.hindawi\.org/i)).closest("li")!;
    expect(within(added).getByText(/^new$/i)).toBeInTheDocument();
    const kept = within(review).getByText(/reach hindawi\.org/i).closest("li")!;
    expect(within(kept).queryByText(/^new$/i)).toBeNull();
    expect(within(review).getByRole("button", { name: "Update" })).toBeInTheDocument();
  });

  it("says a source that is off has an update, and that it stays off", async () => {
    mockApi([
      get("/api/registry", listing(card({ version: "1.1.0", state: "update_available", plugin_state: "disabled" }))),
      post("/api/registry/review-package", { ...REVIEW, version: "1.1.0", added_permissions: [],
                                             state: "update_available", installed_version: "1.0.0",
                                             plugin_state: "disabled" }),
    ]);
    const user = userEvent.setup();
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByText("Off")).toBeInTheDocument();
    await open(user, "Tapas");
    expect(await screen.findByText(/stays off after the update/i)).toBeInTheDocument();
  });

  it("asks for review of an update that is already waiting", async () => {
    mockApi([get("/api/registry", listing(card({ version: "1.1.0", state: "pending_review" })))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByRole("button", { name: "Look at it: Tapas" })).toBeInTheDocument();
  });

  it("never offers an older Registry version over a newer installed one", async () => {
    mockApi([get("/api/registry", listing(card({ state: "installed_newer", installed_version: "2.0.0" })))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByText(/you have a newer version, .2\.0\.0/i)).toBeInTheDocument();
    expect(within(tapas).queryByRole("button")).toBeNull();
  });

  it("labels an adapter this OneShelf cannot run instead of offering it", async () => {
    mockApi([get("/api/registry", listing(card({ state: "incompatible", api: "1.9", installed_version: null })))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByText(/needs a newer oneshelf/i)).toBeInTheDocument();
    expect(within(tapas).queryByRole("button")).toBeNull();
  });

  it("does not call an unsigned claim Official", async () => {
    mockApi([get("/api/registry", listing(card({ signed: false, effective_trust: "community", trust_basis: "none" })))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).queryByText("Official")).toBeNull();
    expect(within(tapas).getByText("Calls itself official, not verified")).toBeInTheDocument();
  });

  it("shows each entry's own trust level, from its signature", async () => {
    mockApi([get("/api/registry", listing(
      card({}),
      card({ id: "example.verified", name: "Verified Books", trust_label: "verified_community",
             effective_trust: "verified_community", trust_basis: "first_party", state: "available",
             installed_version: null }),
      card({ id: "example.claims", name: "Claims Books", trust_label: "verified_community", signed: false,
             effective_trust: "community", trust_basis: "none", state: "available", installed_version: null }),
      card({ id: "example.books", name: "Community Books", trust_label: "community", signed: false,
             effective_trust: "community", trust_basis: "none", state: "available", installed_version: null }),
    ))]);
    show();
    expect(within(await cardFor("Tapas")).getByText("Official")).toBeInTheDocument();
    expect(within(await cardFor("Verified Books")).getByText("Verified community")).toBeInTheDocument();
    expect(within(await cardFor("Claims Books")).getByText("Calls itself verified, not verified here")).toBeInTheDocument();
    const community = await cardFor("Community Books");
    expect(within(community).getByText("Community")).toBeInTheDocument();
    expect(within(community).getByRole("button", { name: "Add: Community Books" })).toBeInTheDocument();
  });

  it("says Signed only when a signature was actually verified", async () => {
    mockApi([get("/api/registry", listing(
      card({}),
      card({ id: "example.signed", name: "Signed Books", signed: true, trust_basis: "signature" }),
      card({ id: "example.vsigned", name: "Signed Verified", trust_label: "verified_community", signed: true,
             effective_trust: "verified_community", trust_basis: "signature" }),
    ))]);
    show();
    const tapas = await cardFor("Tapas");
    expect(within(tapas).getByText("Official")).toBeInTheDocument();
    expect(within(tapas).queryByText(/signed|verified|cryptograph/i)).toBeNull();
    expect(within(await cardFor("Signed Books")).getByText("Official, signed")).toBeInTheDocument();
    expect(within(await cardFor("Signed Verified")).getByText("Verified community, signed")).toBeInTheDocument();
  });

  it("shows the review's trust with the same care", async () => {
    mockApi([
      get("/api/registry", listing(card({ state: "available", installed_version: null }))),
      post("/api/registry/review-package", REVIEW),
    ]);
    const user = userEvent.setup();
    show();
    const review = await open(user, "Tapas");
    await within(review).findByText(/5 tests passed/i);
    expect(within(review).getByText("Official")).toBeInTheDocument();
    expect(within(review).queryByText(/signed|cryptograph/i)).toBeNull();
  });

  it("will not install from a review whose packaged tests failed", async () => {
    mockApi([
      get("/api/registry", listing(card({ state: "available", installed_version: null }))),
      post("/api/registry/review-package", { ...REVIEW, tests_passed: false, test_failures: ["work: 0 items"] }),
    ]);
    const user = userEvent.setup();
    show();
    await open(user, "Tapas");
    expect(await screen.findByText("work: 0 items")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("says why a review was refused", async () => {
    mockApi([
      get("/api/registry", listing(card({ state: "available", installed_version: null }))),
      post("/api/registry/review-package",
           { error: { code: "REVIEW_REJECTED", message: "package hash does not match the registry entry" } }, 422),
    ]);
    const user = userEvent.setup();
    show();
    await open(user, "Tapas");
    expect(await screen.findByRole("alert")).toHaveTextContent("package hash does not match");
  });

  it("stays calm when the Registry cannot be reached, and can try again", async () => {
    const calls = mockApi([get("/api/registry",
      { error: { code: "REGISTRY_UNAVAILABLE", message: "registry unavailable (ConnectError)" } }, 502)]);
    const user = userEvent.setup();
    show();
    expect(await screen.findByText(/sources you have go on working/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(calls.some((c) => c.url.startsWith("/api/registry?") && c.url.includes("refresh=true"))).toBe(true);
  });

  it("says plainly when no Registry is configured", async () => {
    mockApi([get("/api/registry", { configured: false, plugins: [] })]);
    show();
    expect(await screen.findByText("This OneShelf gets no list of sources")).toBeInTheDocument();
    expect(screen.getByText(/ONESHELF_REGISTRY_URL.*docs\/operations\.md/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add from a file" })).toHaveAttribute("href", "/sources/add/file");
  });
});
