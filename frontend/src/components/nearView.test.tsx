/** A shelf of hundreds opens and scrolls like one of ten: only what is near the view is drawn. */
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TestProviders } from "@/test/providers";
import { rowsNear } from "./nearView";
import { WorkCard } from "./WorkCard";
import { WorkGrid } from "./WorkGrid";

describe("rowsNear", () => {
  const rows = Array.from({ length: 100 }, () => 100);
  it("keeps what is near the view and the exact room of the rest", () => {
    const near = rowsNear(rows, -4000, 500);                       // 4,000 px above the window, 500 high
    expect([near.first, near.last]).toEqual([33, 52]);
    expect(near.before + near.after + (near.last - near.first) * 100).toBe(10_000);
  });
  it.each([["above", -50_000, 99], ["below", 50_000, 0]])("keeps one row when all of them are far %s", (_where, top, row) => {
    const near = rowsNear(rows, top, 500);
    expect([near.first, near.last]).toEqual([row, row + 1]);
    expect(near.before + near.after).toBe(9_900);
  });
});

describe("a grid of hundreds", () => {
  const works = Array.from({ length: 300 }, (_, at) => ({ work_id: `w${at}`, title: `Work ${at}` }));
  const grid = (list = works) => <TestProviders><WorkGrid label="Mine">{list.map((work) => <WorkCard key={work.work_id} work={work} />)}</WorkGrid></TestProviders>;
  /** Rows of 100 px in a window of 600, `scrolled` down. */
  const lay = (scrolled: { y: number }) => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: -scrolled.y }) as DOMRect);
    vi.stubGlobal("innerHeight", 600);
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
  };
  const titles = () => within(screen.getByRole("list", { name: "Mine" })).getAllByRole("link").map((link) => link.textContent);
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("draws the first ones, then those the person scrolls to, and tells how many there are", () => {
    const at = { y: 0 };
    lay(at);
    render(grid());
    expect(titles()[0]).toBe("Work 0");
    expect(titles().length).toBeLessThan(30);
    expect(screen.getAllByRole("listitem")[0]).toHaveAttribute("aria-setsize", "300");

    at.y = 20_000;
    act(() => { window.dispatchEvent(new Event("scroll")); });
    expect(titles()).toContain("Work 200");
    expect(titles()).not.toContain("Work 0");
    expect(screen.getByRole("link", { name: "Work 200" }).closest("li")).toHaveAttribute("aria-posinset", "201");
    expect(parseFloat(screen.getByRole("list", { name: "Mine" }).style.paddingTop)).toBeGreaterThan(18_000);
  });

  it("shows what is left when the list becomes short far down", () => {
    const at = { y: 20_000 };
    lay(at);
    const { rerender } = render(grid());
    rerender(grid(works.slice(0, 3)));
    expect(titles()).toEqual(["Work 0", "Work 1", "Work 2"]);
  });

  it("draws all of them where nothing can be measured", () => {
    render(grid());
    expect(titles()).toHaveLength(300);
  });
});
