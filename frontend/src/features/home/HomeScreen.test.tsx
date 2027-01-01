/** Master §31, §32.3–32.5: Home is adaptive, library-first, and never invents content. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeScreen } from "./HomeScreen";
import { renderWithProviders } from "@/test/render";
import type { HomeResponse } from "@/api/types";

const EMPTY: HomeResponse = { hero: null, continue_reading: [], trending: [], latest: [], recently_added: [] };

function respondWith(payload: HomeResponse) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload), {
    status: 200, headers: { "Content-Type": "application/json" },
  })));
}

beforeEach(() => respondWith(EMPTY));
afterEach(() => vi.unstubAllGlobals());

describe("Home", () => {
  it("keeps the room for the goals before they come, and gives it back when they cannot", async () => {
    let come: ((response: Response) => void) | undefined;
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.startsWith("/api/goals")
      ? new Promise<Response>((resolve) => { come = resolve; })
      : Promise.resolve(Response.json(url === "/api/home" ? { continue_reading: [], trending: [], latest: [], recently_added: [], hero: null } : {})))));
    renderWithProviders(<HomeScreen />);
    await waitFor(() => expect(come).toBeDefined());             // asked, and not answered yet
    expect(document.querySelector(".goals--waiting")).not.toBeNull();
    come!(Response.json({ error: { code: "INTERNAL", message: "no" } }, { status: 500 }));
    await waitFor(() => expect(document.querySelector(".goals--waiting")).toBeNull());
  });
  it.each(["en", "ar"] as const)("stands a plain book with the title where the first cover fails in %s", async (language) => {
    respondWith({ ...EMPTY, hero: { reason: "pinned", title: "حكاية القمر", work_id: "w1",
      cover_url: "/api/covers/missing" } });
    renderWithProviders(<HomeScreen />, { language });
    const first = (await screen.findByRole("heading", { level: 3, name: "حكاية القمر" })).closest("article")!;
    await waitFor(() => expect(first.querySelector("img")).not.toBeNull());
    fireEvent.error(first.querySelector("img")!);
    expect(first.querySelector("img")).toBeNull();
    expect(first.querySelector(".cover-placeholder")).toHaveAttribute("data-title", "حكاية القمر");
  });

  it("welcomes a new library without inventing books or statistics", async () => {
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(/welcome/i);
    expect(screen.queryByRole("region", { name: /trending/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /latest releases/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /continue reading/i })).not.toBeInTheDocument();
    expect(screen.getByText(/add your first/i)).toBeInTheDocument();
    expect(screen.queryByText(/\d+ (works|books|readers)/i)).not.toBeInTheDocument();
  });

  it("starts with the book you are in: where you are, and the button that goes on", async () => {
    respondWith({
      ...EMPTY,
      hero: { reason: "continue_reading", title: "The Irregular Chronicle", work_id: "w1", cover_url: null },
      continue_reading: [{ work_id: "w1", title: "The Irregular Chronicle", cover_url: null, fraction: 0.42 },
                         { work_id: "w2", title: "Dune", cover_url: null, fraction: 1 }],
    });
    renderWithProviders(<HomeScreen />);
    const shelf = await screen.findByRole("region", { name: /reading now/i });
    const [first, second] = within(shelf).getAllByRole("listitem");
    expect(within(first!).getByRole("heading", { name: "The Irregular Chronicle" })).toBeInTheDocument();
    expect(within(first!).getByRole("link", { name: /continue reading/i })).toHaveAttribute("href", "/works/w1");
    expect(within(first!).getByText("42% read")).toBeInTheDocument();
    expect(within(second!).getByRole("link", { name: "Dune" })).toHaveAttribute("href", "/works/w2");
    expect(within(second!).getByText("Finished")).toBeInTheDocument();
  });

  it("offers 'What should I read now?' once there is a shelf to pick from, and not before", async () => {
    renderWithProviders(<HomeScreen />);
    await screen.findByText(/add your first/i);
    expect(screen.queryByRole("link", { name: "What should I read now?" })).not.toBeInTheDocument();
  });

  it("links 'What should I read now?' to Discover when the shelf has books", async () => {
    respondWith({ ...EMPTY, recently_added: [{ work_id: "w2", title: "The Manual", cover_url: null, fraction: null }] });
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("link", { name: "What should I read now?" })).toHaveAttribute("href", "/discover");
  });

  it("hides discovery sections that no source supplied", async () => {
    respondWith({ ...EMPTY, recently_added: [{ work_id: "w2", title: "The Manual", cover_url: null, fraction: null }] });
    renderWithProviders(<HomeScreen />);
    const added = await screen.findByRole("region", { name: /recently added/i });
    expect(within(added).getByRole("link", { name: /the manual/i })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /trending/i })).not.toBeInTheDocument();
  });

  it("shows trending only when a source actually provided it, with honest availability", async () => {
    respondWith({
      ...EMPTY,
      trending: [{
        work_id: "w3", title: "حكاية القمر", content_type: "manga", soft: false,
        availability: { ar: 2 },
        provenance: [
          { source_id: "s1", listing_key: "k1", language: "ar", title: "حكاية القمر", url: null },
          { source_id: "s2", listing_key: "k2", language: "ar", title: "حكاية القمر", url: null },
        ],
      }],
    });
    renderWithProviders(<HomeScreen />);
    const trending = await screen.findByRole("region", { name: /trending/i });
    expect(within(trending).getByText("حكاية القمر")).toBeInTheDocument();
    expect(within(trending).getByText(/2 sources/i)).toBeInTheDocument();
  });

  it("says so plainly when the library cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    renderWithProviders(<HomeScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not responding|could not/i);
  });
});
