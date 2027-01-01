/** Master §30, §32.2, §32.13, §44: an inbox on warm paper, and a filtered shortcut to real problems. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Notification } from "@/api/types";
import { AccountProvider } from "@/app/accounts";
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
  it.each([
    ["empty", [], false, false],
    ["unseen", [ITEMS.notifications[0]], true, false],
    ["seen", [ITEMS.notifications[1]], false, true],
    ["mixed", ITEMS.notifications, true, true],
  ] as const)("offers only effective bulk actions for %s inbox", async (_name, notifications, mark, clear) => {
    mockApi([get("/api/notifications", { notifications, needs_attention: 0 })]);
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await screen.findByRole("dialog", { name: /notifications/i });
    if (notifications.length === 0) await screen.findByText(/nothing new/i);
    expect(screen.queryByRole("button", { name: /mark all as seen/i }) !== null).toBe(mark);
    expect(screen.queryByRole("button", { name: /clear seen/i }) !== null).toBe(clear);
  });
  it.each([["en", /Sara.* set a new password for your account/], ["ar", /وضع .*Sara.* كلمة مرور جديدة لحسابك/]] as const)(
    "says in the reader's language that a manager changed the password (%s)", async (language, words) => {
      mockApi([get("/api/notifications", { needs_attention: 0, notifications: [{ ...ITEMS.notifications[0], dedupe_key: "account-password",
        title: "Password changed", summary: "server words", payload: { by: "Sara" }, actions: [] }] })]);
      renderWithProviders(<NotificationsDrawer onClose={() => {}} />, { language });
      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(screen.queryByText("server words")).not.toBeInTheDocument();
    });
  it("shows a failed inbox action without closing the drawer", async () => {
    mockApi([get("/api/notifications", ITEMS),
      post("/api/notifications/mark-all-seen", { error: { message: "Could not mark seen" } }, 503)]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await user.click(await screen.findByRole("button", { name: /mark all as seen/i }));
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
    expect(within(items[1]!).getByText("3 new chapters, from 209 to 211")).toBeInTheDocument();      // one row, not three
  });

  it("marks all seen and clears seen without touching reading state", async () => {
    const calls = mockApi([
      get("/api/notifications", ITEMS),
      post("/api/notifications/mark-all-seen", { updated: 1 }),
      post("/api/notifications/clear-seen", { removed: 1 }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />);
    await screen.findByRole("dialog", { name: /notifications/i });

    await user.click(screen.getByRole("button", { name: /mark all as seen/i }));
    await user.click(screen.getByRole("button", { name: /clear seen/i }));
    expect(calls.some((c) => c.url === "/api/notifications/mark-all-seen")).toBe(true);
    expect(calls.some((c) => c.url === "/api/notifications/clear-seen")).toBe(true);
    expect(calls.every((c) => !c.url.includes("/reader/"))).toBe(true);   // INV-22
  });

  it("needs attention shows only unresolved actionable problems", async () => {
    const calls = mockApi([{ match: (url) => url === "/api/notifications?attention=true", payload: { notifications: [ITEMS.notifications[0]], needs_attention: 1 } },
                           get("/api/notifications", ITEMS)]);
    const user = userEvent.setup();
    renderWithProviders(<NotificationsDrawer onClose={() => {}} />, { notifications: { unseen: 2, attention: 1 } });

    const drawer = screen.getByRole("dialog", { name: "Notifications" });
    expect(await within(drawer).findByText(/3 new chapters/i)).toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: /needs attention.*1/i }));
    await waitFor(() => expect(within(drawer).queryByText(/3 new chapters/i)).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/notifications?attention=true")).toBe(true);
    expect(within(drawer).getByText(/sign in again/i)).toBeInTheDocument();
    expect(within(drawer).queryByText(/3 new chapters/i)).not.toBeInTheDocument();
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
    await screen.findByText(/sign in again/);
    expect(screen.queryAllByRole("link", { name: "Open sources" })).toHaveLength(links);
  });
});
