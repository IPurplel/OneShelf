/** One line and one switch for each source; what it is, how it is doing and what can be done with it are inside. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { Toasts } from "@/components/Toast";
import { del, get, mockApi, post } from "@/test/http";
import { renderLive, renderWithProviders } from "@/test/render";
import { capabilityWords } from "@/i18n/sourceLabels";
import { STRINGS } from "@/test/strings";
import { plainName } from "@/lib/sourceName";
import { mostlyIn, standing, type Source } from "./source";
import { SourcesScreen } from "./SourcesScreen";

const DEX: Source = { id: "oneshelf.mangadex", name: "MangaDex · Manga · Multi", state: "active", version: "1.3.0", trust_label: "official", channel: "registry",
  capabilities: ["search", "reader", "trending"], category: "Manga", languages: ["Multi"], auth_available: false, session_state: "not_connected", can_rollback: false, health: "healthy" };
const TOON: Source = { ...DEX, id: "oneshelf.webtoon", name: "WEBTOON", state: "disabled", category: "Webtoons", languages: ["EN", "AR"], auth_available: true };
const list = (...sources: Source[]) => get("/api/sources", { sources });
const health = (id: string, capabilities = {}) => get(`/api/sources/${id}/health/state`, { capabilities });
const many = (count: number, each: (at: number) => Partial<Source>) => Array.from({ length: count }, (_, at): Source => ({ ...DEX, id: `s${at}`, name: `Source ${at}`, ...each(at) }));

const row = async (name: string) => (await screen.findByText(name)).closest("li")!;
const open = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(await row(name)).getByRole("button"));
  return screen.findByRole("dialog", { name });
};

afterEach(() => vi.unstubAllGlobals());

describe("The word for a source", () => {
  it.each([
    [{ health: "healthy" }, "works"], [{ health: "rate_limited" }, "pause"], [{ health: "degraded" }, "down"], [{ health: "unavailable" }, "down"],
    [{ health: "catalog_suspicious" }, "down"], [{ health: "reconnect_required" }, "signin"], [{ session_state: "expired" }, "signin"],
    [{ state: "disabled", health: "unavailable" }, "off"], [{ state: "pending_review" }, "review"], [{ state: "failed" }, "failed"],
    // Nobody asked it for anything yet, or an older library does not say: that it works would be a guess.
    [{ health: "unknown" }, null], [{ health: undefined }, null],
  ] as const)("%j is %s", (change, word) => expect(standing({ ...DEX, ...change })).toBe(word));

  it.each([
    ["MangaDex · Manga · Multi", "MangaDex"], ["meson press · Academic books · EN/DE", "meson press"], ["El Omda (M'sila) · Journal · AR/EN/FR", "El Omda (M'sila)"],
    ["Maktabat al-Demo", "Maktabat al-Demo"], ["One · Two", "One · Two"], ["Manga", "Manga"],
  ])("the name of %s is %s", (written, name) => expect(plainName(written)).toBe(name));

  it("lays a description out as most of it is written, whatever it opens with", () => {
    expect(mostlyIn("المجلة الأردنية (Jordan Journal of Educational Sciences), an open-access journal")).toBe("ltr");
    expect(mostlyIn("مجلة علمية محكّمة تصدر عن جامعة اليرموك (OJS)")).toBe("rtl");
  });

  it("names what a source can do in one order, and leaves out what is no use to a person", () => {
    const words = (names: string[]) => capabilityWords(names, (key) => STRINGS.en[key], "en");
    expect(words(["reader", "health", "check_session", "search"])).toBe("Search, Reading");
  });
});

describe("Sources", () => {
  it("gives every source its name, its kind and languages in words, one state and a switch", async () => {
    mockApi([list(TOON, DEX)]);
    renderWithProviders(<SourcesScreen />);
    const dex = await row("MangaDex");
    expect(dex).toHaveTextContent("Manga, Multilingual");
    expect(dex).toHaveTextContent("Works");
    expect(within(dex).getByRole("switch", { name: "MangaDex" })).toBeChecked();
    const toon = await row("WEBTOON");
    expect(toon).toHaveTextContent("Webtoons, English, Arabic");
    expect(within(toon).getByRole("switch", { name: "WEBTOON" })).not.toBeChecked();
    // Version, origin and the package's own name are inside.
    expect(dex).not.toHaveTextContent(/1\.3\.0|oneshelf\.|official/i);
    expect(screen.getAllByRole("listitem").map((each) => each.querySelector("bdi")!.textContent)).toEqual(["MangaDex", "WEBTOON"]);
  });

  it("says nothing about a source nobody has used", async () => {
    mockApi([list({ ...DEX, health: "unknown" })]);
    renderWithProviders(<SourcesScreen />);
    expect((await row("MangaDex")).textContent).toBe("MangaDexManga, Multilingual");
  });

  it("switches a source at once, and back when the library refuses", async () => {
    const calls = mockApi([list(TOON, DEX), post("/api/sources/oneshelf.webtoon/enable", { id: TOON.id }),
      post("/api/sources/oneshelf.mangadex/disable", { error: { code: "INVALID_SOURCE_STATE", message: "busy" } }, 409)]);
    const user = userEvent.setup();
    renderWithProviders(<><SourcesScreen /><Toasts /></>);
    await user.click(within(await row("WEBTOON")).getByRole("switch"));
    expect(calls.some((call) => call.url === "/api/sources/oneshelf.webtoon/enable" && call.method === "POST")).toBe(true);
    const dex = within(await row("MangaDex")).getByRole("switch");
    await user.click(dex);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(dex).toBeChecked();
  });

  it("is read again when a source or a sign-in changes elsewhere", async () => {
    const calls = mockApi([list(DEX)]);
    const { emit } = renderLive(<SourcesScreen />);
    await row("MangaDex");
    const before = calls.filter((call) => call.url === "/api/sources").length;
    act(() => emit("source.health", { source_id: DEX.id }));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/sources")).toHaveLength(before + 1));
  });

  it("shortens a long list by name, kind and language, counting what is in every language", async () => {
    mockApi([list(...many(8, () => ({ category: "Books", languages: ["EN"] })), TOON, DEX,
      { ...DEX, id: "u", name: "Unlabeled", category: null, languages: [] }, { ...DEX, id: "gone", name: "Gone", state: "uninstalled", category: "Journal" })]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    await row("MangaDex");
    const kind = screen.getByRole("combobox", { name: "Kind" }), language = screen.getByRole("combobox", { name: "Language" });
    expect(within(kind).getAllByRole("option").map((each) => each.textContent)).toEqual(["All kinds", "Manga (1)", "Webtoons (1)", "Books (8)", "Kind not given (1)"]);
    expect(within(language).getAllByRole("option").map((each) => each.textContent)).toEqual(["All languages", "Arabic (2)", "English (10)", "Multilingual (1)", "Unknown language (1)"]);
    await user.selectOptions(language, "Arabic (2)");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent("2 of 11");
    await user.selectOptions(kind, "Books (8)");
    expect(screen.getByText("No source matches")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    await user.type(screen.getByRole("searchbox", { name: "Find a source by name" }), "webT");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("does not ask to shorten a list that is seen at a glance", async () => {
    mockApi([list(DEX, TOON)]);
    renderWithProviders(<SourcesScreen />);
    await row("MangaDex");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("leads to adding one, also when there is none and for one that waits for approval", async () => {
    mockApi([list({ ...DEX, state: "pending_review" })]);
    const { unmount } = renderWithProviders(<SourcesScreen />);
    expect(within(await row("MangaDex")).getByRole("link", { name: "Look at it" })).toHaveAttribute("href", "/sources/add");
    expect(within(await row("MangaDex")).queryByRole("switch")).toBeNull();
    unmount();
    mockApi([list({ ...DEX, state: "uninstalled" })]);
    renderWithProviders(<SourcesScreen />);
    expect(await screen.findByText("No sources yet")).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: "Add sources" })) expect(link).toHaveAttribute("href", "/sources/add");
  });

  it("is for account managers, and asks the library nothing for anybody else", async () => {
    const calls = mockApi([list(DEX), get("/api/profiles", { current: "b", profiles: [{ id: "a", name: "Omar", is_manager: true }, { id: "b", name: "Lina", is_manager: false }], setup_required: false })]);
    renderWithProviders(<AccountProvider><SourcesScreen /></AccountProvider>);
    expect(await screen.findByText(/account manager/i)).toBeInTheDocument();
    expect(calls.some((call) => call.url === "/api/sources")).toBe(false);
  });
});

describe("One source", () => {
  it.each([
    ["en", "2026-10-18T12:30:00Z", null], ["en", null, "Never yet"], ["en", undefined, "Not known"], ["en", "not a time", "Not known"],
    ["ar", null, "لم يستجب بعد"], ["ar", undefined, "غير معروف"],
  ] as const)("tells never from not known: %s %s", async (language, last_successful_check_at, words) => {
    mockApi([list({ ...DEX, last_successful_check_at }), health(DEX.id)]);
    renderWithProviders(<SourcesScreen />, { language });
    const sheet = await open(userEvent.setup(), "MangaDex");
    const at = within(sheet).getByText(language === "ar" ? "آخر استجابة" : "Last answered").nextElementSibling!;
    if (words) { expect(at).toHaveTextContent(words); expect(at.querySelector("time")).toBeNull(); }
    else expect(at.querySelector("time")).toHaveAttribute("datetime", "2026-10-18T12:30:00Z");
  });

  it("names what fails and what to do when a site has changed", async () => {
    mockApi([list({ ...DEX, health: "degraded" }), health(DEX.id, {
      search: { state: "degraded", hint: "plugin_update_may_be_needed" }, reader: { state: "healthy", hint: null } })]);
    renderWithProviders(<SourcesScreen />);
    const alert = within(await open(userEvent.setup(), "MangaDex")).getByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent("The site has probably changed its pages."));
    expect(alert).toHaveTextContent("What fails: Search.");
  });

  it.each([
    ["bundled", "official", "OneShelf itself"], ["registry", "official", "The published list, official"], ["registry", "verified_community", "The published list, verified community"],
    ["registry", "community", "The published list, community"], ["upload", "local", "A file, or made here"],
  ])("says where it comes from, and no more than is known: %s %s", async (channel, trust_label, words) => {
    mockApi([list({ ...DEX, channel, trust_label }), health(DEX.id)]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    const sheet = await open(user, "MangaDex");
    expect(within(sheet).queryByText("1.3.0")).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: "Version and origin" }));
    expect(within(sheet).getByText(words)).toBeInTheDocument();
    expect(within(sheet).getByText("1.3.0")).toBeInTheDocument();
    expect(within(sheet).getByText("oneshelf.mangadex")).toBeInTheDocument();
  });

  it("goes back a version only where there is one", async () => {
    const calls = mockApi([list({ ...DEX, can_rollback: true }, TOON), health(DEX.id), post("/api/sources/oneshelf.mangadex/rollback", {})]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    let sheet = await open(user, "WEBTOON");
    await user.click(within(sheet).getByRole("button", { name: "Version and origin" }));
    expect(within(sheet).queryByRole("button", { name: /version before/i })).toBeNull();
    await user.keyboard("{Escape}");
    sheet = await open(user, "MangaDex");
    await user.click(within(sheet).getByRole("button", { name: "Version and origin" }));
    await user.click(within(sheet).getByRole("button", { name: /version before/i }));
    expect(calls.some((call) => call.url === "/api/sources/oneshelf.mangadex/rollback" && call.method === "POST")).toBe(true);
  });

  it("speaks Arabic throughout", async () => {
    mockApi([list(DEX), health(DEX.id)]);
    renderWithProviders(<SourcesScreen />, { language: "ar" });
    expect(await row("MangaDex")).toHaveTextContent("مانجا، متعددة اللغات");
    const sheet = await open(userEvent.setup(), "MangaDex");
    expect(within(sheet).getByText("البحث، القراءة، الأعمال الرائجة")).toBeInTheDocument();
  });

  it("offers signing in only to a site with accounts, while the source is on", async () => {
    mockApi([list(DEX, TOON), health(DEX.id)]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    for (const name of ["MangaDex", "WEBTOON"]) {
      expect(within(await open(user, name)).queryByRole("button", { name: /sign in/i })).toBeNull();
      await user.keyboard("{Escape}");
    }
  });

  it("puts signing in first when the site asks for it, and comes back to the source", async () => {
    mockApi([list({ ...TOON, state: "active", session_state: "expired" }), health(TOON.id)]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    expect(await row("WEBTOON")).toHaveTextContent("Needs sign-in");
    const sheet = await open(user, "WEBTOON");
    await user.click(within(within(sheet).getByRole("alert")).getByRole("button", { name: "Sign in with my account" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign in to WEBTOON" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "WEBTOON" })).toBeInTheDocument();
  });

  it("signs out of a site only where somebody is signed in", async () => {
    const calls = mockApi([list({ ...TOON, state: "active", session_state: "connected" }), health(TOON.id), del("/api/sources/oneshelf.webtoon/session", {})]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    const sheet = await open(user, "WEBTOON");
    expect(within(sheet).queryByRole("button", { name: /sign in/i })).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: "Sign out there" }));
    expect(calls.some((call) => call.url === "/api/sources/oneshelf.webtoon/session" && call.method === "DELETE")).toBe(true);
  });

  it("removes a source only after saying what stays", async () => {
    const calls = mockApi([list(DEX), health(DEX.id), del("/api/sources/oneshelf.mangadex", {})]);
    const user = userEvent.setup();
    renderWithProviders(<SourcesScreen />);
    await user.click(within(await open(user, "MangaDex")).getByRole("button", { name: "Remove source" }));
    const question = await screen.findByRole("dialog", { name: "Remove MangaDex?" });
    expect(question).toHaveTextContent("Your works, downloads and places in them stay.");
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(within(question).getByRole("button", { name: "Remove source" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/sources/oneshelf.mangadex")).toBe(true);
  });
});
