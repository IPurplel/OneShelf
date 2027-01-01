/** History: each day once, each work once in it, and every chapter still to be found. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { get, mockApi } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { HistoryScreen } from "./HistoryScreen";

const entry = (day: number, hour: number, unit: string, more = {}) => ({
  updated_at: new Date(2026, 11, day, hour).toISOString(), read_state: "read", fraction: 1, unit_title: unit,
  work_id: "w1", work_title: "Salt Roads", cover_url: null, ...more,
});

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 31, 12) }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("History", () => {
  it("names a work once a day, with the last chapter and how far, and shows the other chapters when asked", async () => {
    mockApi([get("/api/history", { entries: [
      entry(31, 11, "Chapter 3", { read_state: "partial", fraction: 0.43 }), entry(31, 10, "Chapter 2"),
      entry(31, 9, "الفصل 9", { work_id: "w2", work_title: "الأمير" }), entry(31, 8, "Chapter 1"), entry(30, 9, "Prologue")] })]);
    const user = userEvent.setup();
    renderWithProviders(<HistoryScreen />);
    const today = within(await screen.findByRole("region", { name: "Today" }));
    expect(today.getAllByRole("link").map((each) => each.getAttribute("href"))).toEqual(["/works/w1", "/works/w2"]);
    expect(today.getAllByRole("link")[0]).toHaveTextContent(/Salt Roads.*Chapter 3.*43% read/);
    expect(today.queryByRole("list", { name: "" })).not.toBeNull();
    expect(today.getByText("Chapter 2")).not.toBeVisible();
    await user.click(today.getByRole("button", { name: "2 more chapters" }));
    expect(today.getByText("Chapter 2")).toBeVisible();
    expect(today.getByText("Chapter 1")).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Yesterday" })).getByText("Prologue")).toBeInTheDocument();
  });

  it("reaches further back only when asked", async () => {
    const calls = mockApi([get("/api/history", { entries: Array.from({ length: 200 }, (_, index) => entry(1, 1, `Chapter ${index}`)) })]);
    const user = userEvent.setup();
    renderWithProviders(<HistoryScreen />);
    await user.click(await screen.findByRole("button", { name: "Show older days" }));
    expect(calls.at(-1)!.url).toBe("/api/history?limit=500");
  });

  it("sends somebody who has read nothing to the shelf", async () => {
    mockApi([get("/api/history", { entries: [] })]);
    renderWithProviders(<HistoryScreen />);
    expect(await screen.findByRole("heading", { name: "Nothing read yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the shelf" })).toHaveAttribute("href", "/shelf");
  });
});
