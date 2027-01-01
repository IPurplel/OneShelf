/** Statistics: how far the shelf has been read, the last thirty days, and what stands on it. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { get, mockApi } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { StatsScreen } from "./StatsScreen";

const STATS = {
  library: { works: 300, shelf: 300, units: 13436, favorites: 40, follows: 67 },
  reading: { unread: 8786, partial: 114, read: 4536, completion_rate: 0.98 },
  downloads: { completed: 389, total_bytes: 1_055_252_864, total_pages: 4673 },
  content_types: [{ type: "manga", count: 117 }, { type: "unknown", count: 3 }, { type: "zine", count: 1 }],
  activity: [{ day: "2026-12-25", count: 32 }, { day: "2026-12-31", count: 8 }],
};

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T12:00:00Z") }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Statistics", () => {
  it("says how far the shelf is read, in words", async () => {
    mockApi([get("/api/stats", STATS)]);
    renderWithProviders(<StatsScreen />);
    expect(await screen.findByRole("heading", { name: "4,536 of 13,436 chapters on your shelf read" })).toBeInTheDocument();
    expect(screen.getByText("114 begun, 8,786 not opened yet.")).toBeInTheDocument();
    expect(screen.getByText("You finish 98% of what you begin.")).toBeInTheDocument();
  });

  it("counts the last thirty days and names the fullest, also for somebody who cannot see the drawing", async () => {
    mockApi([get("/api/stats", STATS)]);
    renderWithProviders(<StatsScreen />);
    const month = within(await screen.findByRole("region", { name: "The last 30 days" }));
    expect(month.getByText("40 chapters opened or read. The most in one day was 32, on Friday, December 25.")).toBeInTheDocument();
    expect(month.getAllByRole("listitem").map((each) => each.textContent)).toEqual(["Friday, December 25: 32", "Thursday, December 31: 8"]);
  });

  it("keeps everything the shelf and the files were counted by", async () => {
    mockApi([get("/api/stats", STATS)]);
    renderWithProviders(<StatsScreen />);
    const facts = (name: string) => within(screen.getByRole("region", { name })).getAllByRole("definition").map((each) => each.textContent?.replace(/[⁨⁩]/g, ""));
    await screen.findByRole("region", { name: "On your shelf" });
    expect(facts("On your shelf")).toEqual(["300", "40", "67", "117", "3", "1"]);
    expect(facts("Downloaded files")).toEqual(["389", "4,673", "1006 MB"]);
    expect(screen.getByText("Not sorted")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
  });

  it("says what to do when there is nothing to count", async () => {
    mockApi([get("/api/stats", { ...STATS, library: { works: 0, shelf: 0, units: 0, favorites: 0, follows: 0 } })]);
    renderWithProviders(<StatsScreen />);
    expect(await screen.findByRole("heading", { name: "Nothing to count yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Find something to read" })).toHaveAttribute("href", "/discover");
  });

  it("can be asked again after it failed", async () => {
    const routes = [get("/api/stats", { error: { code: "INTERNAL", message: "x" } }, 500)];
    mockApi(routes);
    const user = userEvent.setup();
    renderWithProviders(<StatsScreen />);
    await screen.findByRole("alert");
    routes[0] = get("/api/stats", STATS);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "On your shelf" })).toBeInTheDocument();
  });
});
