/** Master §20, §32.10: what you follow, what does not answer first, and a way to look again that never downloads. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useResource } from "@/api/useApi";
import { Toasts } from "@/components/Toast";
import { get, mockApi, post, type Route } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { Following } from "./Following";
import type { Follow } from "./follows";

const follow = (work_id: string, work_title: string, more: Partial<Follow> = {}): Follow => ({
  work_id, work_title, track_id: `t-${work_id}`, source_id: "mangadex", source_name: "MangaDex", language: "en", state: "up_to_date",
  last_attempted_at: null, last_successful_at: new Date().toISOString(), unseen_releases: 0, ...more,
});
const FOLLOWS = [follow("w1", "The Irregular Chronicle", { state: "new_releases", unseen_releases: 3 }),
  follow("w2", "Second Story", { state: "degraded" }), follow("w3", "Third Story", { last_successful_at: null })];

const changed = vi.fn();
function Alone() {
  return <><Following resource={useResource<{ follows: Follow[] }>("/api/follows")} onDone={changed} /><Toasts /></>;
}
const open = (follows: Follow[] = FOLLOWS, more: Route[] = [], language: "en" | "ar" = "en") => {
  const calls = mockApi([...more, get("/api/follows", { follows })]);
  renderWithProviders(<Alone />, { language });
  return calls;
};
afterEach(() => { vi.unstubAllGlobals(); changed.mockClear(); });

describe("what you follow", () => {
  it("starts with what does not answer, and says of the rest when it was checked", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "You follow 3 works" })).toBeInTheDocument();
    const [troubled, quiet] = screen.getAllByRole("region");
    expect(within(troubled!).getByRole("link")).toHaveTextContent("Second Story");
    expect(troubled).toHaveTextContent(/hasn't responded/);
    expect(quiet).toHaveTextContent("Last checked today");
    expect(quiet).toHaveTextContent("Not checked yet");
    expect(quiet).toHaveTextContent(/From .?MangaDex.?, in English/);
  });

  it("keeps two languages of one work apart and checks the one that was pressed", async () => {
    const user = userEvent.setup();
    const calls = open([follow("w1", "Dune", { track_id: "t-en" }), follow("w1", "Dune", { track_id: "t-ar", language: "ar" })],
      [post("/api/follows/w1/check", { state: "up_to_date", new_units: [] })]);
    expect((await screen.findAllByRole("link", { name: "Dune" })).map((link) => link.getAttribute("href"))).toEqual(["/works/w1?track=t-en", "/works/w1?track=t-ar"]);
    expect(screen.getByRole("heading", { name: "You follow 1 work" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check Dune in Arabic now" }));
    expect(await screen.findByText("Nothing new")).toBeInTheDocument();
    expect(calls).toContainEqual({ url: "/api/follows/w1/check?language=ar", method: "POST", body: undefined });
    expect(changed).toHaveBeenCalledOnce();
  });

  it("checks all of them, and never downloads by doing so", async () => {
    const user = userEvent.setup();
    const calls = open(FOLLOWS, [post("/api/follows/check-all", { checked: 3 })]);
    await user.click(await screen.findByRole("button", { name: "Check all" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(calls.every(({ url }) => !url.startsWith("/api/downloads"))).toBe(true);   // INV-09
  });

  it("says what came", async () => {
    const user = userEvent.setup();
    open(FOLLOWS, [post("/api/follows/w3/check", { state: "new_releases", new_units: [{}, {}] })]);
    await user.click(await screen.findByRole("button", { name: /^Check Third Story/ }));
    expect(await screen.findByText("2 new chapters came")).toBeInTheDocument();
  });

  it("says that a check failed, and the list stays", async () => {
    const user = userEvent.setup();
    open(FOLLOWS, [post("/api/follows/check-all", { error: { message: "Check unavailable" } }, 503)]);
    await user.click(await screen.findByRole("button", { name: "Check all" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check unavailable");
    expect(screen.getByRole("link", { name: "The Irregular Chronicle" })).toBeInTheDocument();
  });

  it.each([["en", "Find works to follow"], ["ar", "ابحث عن أعمال لمتابعتها"]] as const)("leads to Explore while it is empty in %s", async (language, words) => {
    open([], [], language);
    expect(await screen.findByRole("link", { name: words })).toHaveAttribute("href", "/discover");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
