/** Master §30, §32.2, §32.13, §44: an inbox on warm paper, and a filtered shortcut to real problems. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Notification } from "@/api/types";
import { AccountProvider } from "@/app/accounts";
import { useNotifications } from "@/app/notifications";
import { Toasts } from "@/components/Toast";
import { NotificationsDrawer } from "./NotificationsDrawer";
import { renderWithProviders } from "@/test/render";
import { get, mockApi, post } from "@/test/http";

const about = (known: Partial<NonNullable<Notification["about"]>> = {}) => ({ work_title: null, unit: null, source_name: null, storage_root_name: null, ...known });

const ITEMS = {
  notifications: [
    { id: "n1", dedupe_key: "source-auth:mangadex", notification_class: "important", state: "active", seen: false,
      count: 4, title: "Reconnect required", summary: "mangadex needs you to sign in again.", about: about({ source_name: "MangaDex" }),
      actions: ["reconnect"], payload: { source_id: "mangadex" }, created_at: "2026-09-18T09:00:00+00:00",
      updated_at: "2026-09-18T09:00:00+00:00" },
    { id: "n2", dedupe_key: "new-release:w1", notification_class: "important", state: "active", seen: true,
      count: 1, title: "Ash", summary: "3 new releases · Ch. 209–211", actions: ["open"], about: about({ work_title: "Ash" }),
      payload: { work_id: "w1", units: [{ number: "210" }, { number: "209" }, { number: "211" }] },
      created_at: "2026-09-18T08:00:00+00:00", updated_at: "2026-09-18T08:00:00+00:00" },
  ],
  needs_attention: 1,
};

afterEach(() => vi.unstubAllGlobals());

describe("Notifications", () => {
  const SEEN = post("/api/notifications/mark-all-seen", { updated: 1 });
  const HELD = { ...ITEMS.notifications[0]!, id: "h", dedupe_key: "account-password", title: "server title", summary: "server words", actions: [], about: about(),
    payload: { by: "Sara", held: true, opened_at: [] as string[] } };
  const open = (notifications: readonly object[], needs_attention = 0) => mockApi([get("/api/notifications", { notifications, needs_attention }), SEEN,
    post("/api/notifications/clear-seen", { removed: 1 })]);

  it.each([
    ["nothing", [], false, false],
    ["new ones", [ITEMS.notifications[0]!], true, false],
    ["seen ones", [ITEMS.notifications[1]!], false, true],
    ["new and seen ones", ITEMS.notifications, true, false],                     // emptying waits until nothing is marked as new
    ["one that is held", [HELD], false, false],
    ["one that is held, and seen ones", [HELD, ITEMS.notifications[1]!], false, true],
  ] as const)("offers above the list only what would do something: %s", async (_name, notifications, mark, clear) => {
    open(notifications);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await (notifications.length === 0 ? screen.findByText(/nothing new/i) : screen.findByRole("list"));
    const button = screen.queryByRole("button", { name: /mark all as seen|clear seen/i });
    expect(button?.textContent ?? null).toBe(mark ? "Mark all as seen" : clear ? "Clear seen" : null);
    if (button) expect(button.compareDocumentPosition(screen.getByRole("list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("counts as seen what was opened, and keeps the marks until the list is closed", async () => {
    let seen = false;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "POST") seen = true;
      return Response.json({ needs_attention: 1, notifications: ITEMS.notifications.map((item) => ({ ...item, seen: item.seen || seen })) });
    }));
    const Bell = () => <p>new: {useNotifications().unseen}</p>;
    renderWithProviders(<><Bell /><NotificationsDrawer onClose={() => {}} /></>, { notifications: { unseen: 1, attention: 1 } });
    expect(screen.getByText("new: 1")).toBeInTheDocument();
    expect(await screen.findByText("new: 0")).toBeInTheDocument();
    expect(calls.filter((call) => call === "POST /api/notifications/mark-all-seen")).toHaveLength(1);
    expect(screen.getAllByRole("listitem")[0]).toHaveAttribute("data-seen", "false");
    await userEvent.click(screen.getByRole("button", { name: "Mark all as seen" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")[0]).toHaveAttribute("data-seen", "true"));
    expect(screen.getByRole("button", { name: "Clear seen" })).toBeInTheDocument();
  });

  it("says which ones still need somebody, also once they were seen", async () => {
    open([{ ...ITEMS.notifications[0]!, seen: true, needs_attention: true }, { ...ITEMS.notifications[1]!, needs_attention: false }], 1);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    const rows = await screen.findAllByRole("listitem");
    expect(within(rows[0]!).getByText("Needs attention")).toBeInTheDocument();
    expect(within(rows[1]!).queryByText("Needs attention")).toBeNull();
  });

  describe("about a password that a manager set", () => {
    const say = async (payload: object, language: "en" | "ar") => {
      const calls = open([{ ...HELD, payload }]);
      renderWithProviders(<NotificationsDrawer onClose={() => {}} />, { language });
      return { row: await screen.findByRole("listitem"), calls };
    };

    it.each([
      ["en", 0, null], ["en", 1, /opened once since then, on .*2026/], ["en", 3, /opened 3 times since then, last on .*Oct 3, 2026/],
      ["ar", 0, null], ["ar", 1, /بعدها مرة واحدة، في/], ["ar", 2, /بعدها مرتين، آخرهما في/], ["ar", 3, /بعدها 3 مرات، آخرها في/], ["ar", 11, /بعدها 11 مرة، آخرها في/],
    ] as const)("says in %s who knows it, and that the account was opened %i times, but not by whom", async (language, times, words) => {
      const opened_at = Array.from({ length: times }, (_, at) => `2026-10-${String(at + 1).padStart(2, "0")}T12:00:00+00:00`);
      const { row, calls } = await say({ by: "Sara", held: true, opened_at }, language);
      expect(row).toHaveTextContent(language === "en" ? /Sara.* set it and still knows it/ : /من .*Sara.*، وهي لدى .*Sara/);
      if (words) expect(row).toHaveTextContent(words); else expect(row).not.toHaveTextContent(/opened|فُتح/);
      expect(row).not.toHaveTextContent("server");
      expect(row).toHaveAttribute("data-seen", "false");
      expect(within(row).getByRole("link")).toHaveAttribute("href", "/me");
      expect(calls.filter((call) => call.method === "POST")).toEqual([]);       // it would change nothing
    });

    it.each([["en", /Sara.* set a new password for your account/], ["ar", /كلمة المرور الجديدة لحسابك من .*Sara/]] as const)(
      "is one short line once the account has a password of its own (%s)", async (language, words) => {
        const { row } = await say({ by: "Sara", held: false, opened_at: ["2026-10-01T12:00:00+00:00"] }, language);
        expect(row).toHaveTextContent(words);
        expect(row).not.toHaveTextContent(/opened|فُتح/);
        expect(within(row).queryByRole("link")).toBeNull();
      });
  });

  it("shows a failed inbox action without closing the drawer", async () => {
    mockApi([get("/api/notifications", ITEMS),
      post("/api/notifications/mark-all-seen", { error: { message: "Could not mark seen" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await screen.findByRole("list");
    expect(screen.queryByRole("alert")).toBeNull();                              // nobody pressed anything yet
    await user.click(screen.getByRole("button", { name: /mark all as seen/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not mark seen");
    expect(screen.getByRole("dialog", { name: /notifications/i })).toBeInTheDocument();
  });
  it("lists what happened, newest first, marking what is unseen", async () => {
    mockApi([get("/api/notifications", ITEMS)]);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);

    const drawer = await screen.findByRole("dialog", { name: /notifications/i });
    const items = within(drawer).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText(/MangaDex.* wants you to sign in again/)).toBeInTheDocument();
    expect(items[0]!.getAttribute("data-seen")).toBe("false");
    expect(within(items[1]!).getByText("Chapters 209 to 211 are new")).toBeInTheDocument();      // one row, not three
  });

  it("clears what was seen without touching reading state", async () => {
    const calls = open([ITEMS.notifications[1]!]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await user.click(await screen.findByRole("button", { name: /clear seen/i }));
    expect(calls.some((c) => c.url === "/api/notifications/clear-seen")).toBe(true);
    expect(calls.every((c) => !c.url.includes("/reader/"))).toBe(true);   // INV-22
  });

  it("needs attention shows only unresolved actionable problems", async () => {
    const calls = mockApi([{ match: (url) => url === "/api/notifications?attention=true", payload: { notifications: [ITEMS.notifications[0]], needs_attention: 1 } },
                           get("/api/notifications", ITEMS)]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />, { notifications: { unseen: 2, attention: 1 } });

    const drawer = screen.getByRole("dialog", { name: "Notifications" });
    expect(await within(drawer).findByText(/Chapters 209 to 211/)).toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: /needs attention.*1/i }));
    await waitFor(() => expect(within(drawer).queryByText(/Chapters 209 to 211/)).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/notifications?attention=true")).toBe(true);
    expect(within(drawer).getByText(/sign in again/i)).toBeInTheDocument();
    expect(within(drawer).queryByText(/Chapters 209 to 211/)).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: /mark all as seen|clear seen/i })).not.toBeInTheDocument();
  });

  it("keeps the filtered empty state free of bulk actions", async () => {
    mockApi([get("/api/notifications", { notifications: [], needs_attention: 0 })]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await user.click(screen.getByRole("tab", { name: /needs attention/i }));
    expect(await screen.findByText(/nothing needs your attention/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark all as seen|clear seen/i })).not.toBeInTheDocument();
  });

  it("says plainly when there is nothing to report", async () => {
    mockApi([get("/api/notifications", { notifications: [], needs_attention: 0 })]);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    expect(await screen.findByText(/nothing new/i)).toBeInTheDocument();
  });

  const notice = (dedupe_key: string, payload: object, known = {}, more = {}) => ({ ...ITEMS.notifications[0]!, dedupe_key, payload, about: about(known),
    title: "server title", summary: "server words", ...more });
  const plain = (text: string | null) => text?.replace(/[\u2066-\u2069]/g, "") ?? "";

  it.each([
    ["new-release:w", { units: [{ number: "7" }] }, { work_title: "Ash" }, "Ash", "Chapter 7 is new", "جديد: الفصل 7"],
    ["new-release:w", { units: [{ number: "8" }, { number: "7" }] }, { work_title: "Ash" }, "Ash", "Chapters 7 and 8 are new", "جديد: الفصلان 7 و8"],
    ["new-release:w", { units: [{ number: "7" }, { number: "9" }] }, { work_title: "Ash" }, "Ash", "2 new chapters", "فصلان جديدان"],
    ["new-release:w", { units: [{ number: "7" }, { number: null, title: "Extra" }] }, { work_title: "Ash" }, "Ash", "2 new chapters", "فصلان جديدان"],
    ["download-failed:u", { category: "transport" }, { work_title: "Ash", unit: { number: "2", title: "Chapter 2" } }, "Ash", "Chapter 2 was not downloaded. The source could not be reached", "لم يُنزَّل الفصل 2. "],
    ["download-failed:u", { category: "new kind" }, { work_title: "A book", unit: { number: null, title: "A book" } }, "A book", "It was not downloaded. Try again", "لم يُنزَّل. أعد المحاولة"],
    ["storage-low:r", { free_bytes: 5_368_709_120 }, {}, null, "5.0 GB were left", "بقي 5.0 GB"],
    ["storage-unavailable:r", {}, { storage_root_name: "Big disk" }, null, "Downloads to it wait", "تنتظر التنزيلات"],
    ["catalog-suspicious:s", {}, { source_name: "Kotoba" }, null, "kept the list it had", "أبقى ون شيلف"],
    ["source-bootstrap:s", { detail: "secret detail" }, { source_name: "Kotoba" }, null, "It comes with OneShelf", "يأتي مع ون شيلف"],
    ["plugin-update:s", { version: "1.2.0" }, { source_name: "Kotoba · Manga · AR" }, null, "an update for KotobaVersion 1.2.0", "الإصدار 1.2.0"],
    ["backup-failed", {}, {}, null, "could not write the copy", "لم يستطع ون شيلف"],
  ] as const)("words %s in the reader's language %#", async (key, payload, known, title, english, arabic) => {
    for (const [language, words] of [["en", english], ["ar", arabic]] as const) {
      mockApi([get("/api/notifications", { needs_attention: 0, notifications: [notice(key, payload, known)] })]);
      const { unmount } = renderWithProviders(<NotificationsDrawer onClose={() => {}} />, { language });
      const row = await screen.findByRole("listitem");
      expect(plain(row.textContent)).toContain(words);
      if (title !== null) expect(within(row).getByText(title)).toBeInTheDocument();
      expect(row).not.toHaveTextContent(/server|secret/);
      unmount();
    }
  });

  it("uses the library's own words only for a notice it does not know", async () => {
    mockApi([get("/api/notifications", { needs_attention: 0, notifications: [notice("from-tomorrow", {})] })]);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    expect(await screen.findByText("server title")).toBeInTheDocument();
    expect(screen.getByText("server words")).toBeInTheDocument();
  });

  it("tries a download again, and says so", async () => {
    const calls = mockApi([get("/api/notifications", { needs_attention: 1, notifications: [notice("download-failed:u1", { unit_id: "u1", work_id: "w1" }, { work_title: "Ash" })] }),
      post("/api/downloads", { batch_id: "b" })]);
    const user = userEvent.setup();
    renderWithProviders(<><NotificationsDrawer onClose={() => {}} /><Toasts /></>);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.find((call) => call.url === "/api/downloads")?.body).toEqual({ unit_ids: ["u1"] }));
    expect(await screen.findByText("It is in your downloads again.")).toBeInTheDocument();
  });

  it("says that a problem is solved, and asks for nothing then", async () => {
    mockApi([get("/api/notifications", { needs_attention: 0, notifications: [notice("storage-low:r", { free_bytes: 1 }, {}, { state: "resolved" })] })]);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    expect(await screen.findByText("Solved")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([["a", 1], ["b", 0]] as const)("sends only a manager to the sources (account %s)", async (current, links) => {
    mockApi([get("/api/profiles", { current, profiles: [{ id: "a", name: "Omar", is_manager: true }, { id: "b", name: "Lina", is_manager: false }], setup_required: false }),
      get("/api/notifications", { needs_attention: 1, notifications: [ITEMS.notifications[0]] })]);
    renderWithProviders(<AccountProvider><NotificationsDrawer onClose={() => {}} /></AccountProvider>);
    await screen.findByText(links ? /wants you to sign in again/ : /wait until somebody signs in. Tell .*Omar/);
    expect(screen.queryAllByRole("link", { name: "Open sources" })).toHaveLength(links);
  });
});
