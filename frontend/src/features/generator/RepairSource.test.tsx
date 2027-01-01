/** A repair is shown before it is used, and one that failed the tests of the source cannot be used at all. */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Toasts } from "@/components/Toast";
import { mockApi, post } from "@/test/http";
import { renderWithProviders } from "@/test/render";
import { RepairSource } from "./RepairSource";

const AT = "/api/generator/repair/oneshelf.example";
const BROKEN = post(`${AT}/diagnose`, { checked: ["search", "listing"], broken: ["search"], details: { search: "no items matched li.result" }, healthy: false });
const repair = (validated: boolean) => post(AT, { version: "1.0.1", path: "/work/repair.osp", validated, installed: false, notes: ["looked at 2 pages"],
  changes: [{ capability: "search", field_name: "title", before: "h3 a", after: "h2 > a.title" }] });
const button = (name: string) => screen.findByRole("button", { name });

afterEach(() => vi.unstubAllGlobals());

describe("Repairing a source", () => {
  it("names what fails, shows every change, and uses the repair only when asked", async () => {
    const calls = mockApi([BROKEN, post(`${AT}/activate`, { version: "1.0.1", state: "active" }), repair(true)]);
    const repaired = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<><RepairSource id="oneshelf.example" name="Example" onRepaired={repaired} /><Toasts /></>);
    await user.click(await button("Check the site now"));
    expect(await screen.findByText("no items matched li.result")).toBeInTheDocument();
    await user.click(await button("Propose a repair"));
    expect(await screen.findByText("h2 > a.title")).toBeInTheDocument();
    expect(screen.getByText("h3 a")).toBeInTheDocument();
    expect(repaired).not.toHaveBeenCalled();
    await user.click(await button("Use the repaired source"));
    expect(calls.find((call) => call.url === `${AT}/activate`)?.body).toEqual({ approved_permissions: [], path: "/work/repair.osp" });
    expect(await screen.findByText("Example now works with the repair.")).toBeInTheDocument();
    expect(repaired).toHaveBeenCalled();
  });

  it("does not offer a repair that failed the tests", async () => {
    mockApi([BROKEN, repair(false)]);
    const user = userEvent.setup();
    renderWithProviders(<RepairSource id="oneshelf.example" name="Example" onRepaired={() => {}} />);
    await user.click(await button("Check the site now"));
    await user.click(await button("Propose a repair"));
    expect(await screen.findByText(/did not pass the tests/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use the repaired source" })).toBeNull();
  });

  it("says so when nothing is wrong", async () => {
    mockApi([post(`${AT}/diagnose`, { checked: ["search"], broken: [], details: {}, healthy: true })]);
    const user = userEvent.setup();
    renderWithProviders(<RepairSource id="oneshelf.example" name="Example" onRepaired={() => {}} />);
    await user.click(await button("Check the site now"));
    expect(await screen.findByText(/nothing to repair/i)).toBeInTheDocument();
  });
});
