/** Master §30, §32.2, §32.13, §44: an inbox on warm paper, and a filtered shortcut to real problems. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotificationsDrawer } from "./NotificationsDrawer";
import { renderWithProviders } from "@/test/render";
import { get, mockApi, post } from "@/test/http";

const ITEMS = {
  notifications: [
    { id: "n1", dedupe_key: "source-auth:mangadex", notification_class: "important", state: "active", seen: false,
      count: 1, title: "Reconnect required", summary: "MangaDex needs you to sign in again.",
      actions: ["reconnect"], payload: {}, created_at: "2026-09-18T09:00:00+00:00",
      updated_at: "2026-09-18T09:00:00+00:00" },
    { id: "n2", dedupe_key: "new-release:w1", notification_class: "important", state: "active", seen: true,
      count: 3, title: "New releases", summary: "Ch. 209–211", actions: ["open"], payload: {},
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
  it.each([["en", /Sara set a new password for your account/], ["ar", /وضع Sara كلمة مرور جديدة لحسابك/]] as const)(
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
    expect(within(items[0]!).getByText(/reconnect required/i)).toBeInTheDocument();
    expect(items[0]!.getAttribute("data-seen")).toBe("false");
    expect(within(items[1]!).getByText(/3/)).toBeInTheDocument();      // grouped count, not three rows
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
    expect(await within(drawer).findByText(/new releases/i)).toBeInTheDocument();
    await user.click(within(drawer).getByRole("tab", { name: /needs attention.*1/i }));
    await waitFor(() => expect(within(drawer).queryByText(/new releases/i)).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/notifications?attention=true")).toBe(true);
    expect(within(drawer).getByText(/reconnect required/i)).toBeInTheDocument();
    expect(within(drawer).queryByText(/new releases/i)).not.toBeInTheDocument();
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
});
