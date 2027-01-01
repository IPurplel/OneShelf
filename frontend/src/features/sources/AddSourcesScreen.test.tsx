/** Three ways to a new source, each with an address of its own. */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { AccountProvider } from "@/app/accounts";
import { get, mockApi } from "@/test/http";
import { renderApp, renderWithProviders } from "@/test/render";
import { AddSourcesScreen } from "./AddSourcesScreen";

const REGISTRY = get("/api/registry", { configured: false, plugins: [] });

afterEach(() => vi.unstubAllGlobals());

it("starts with the list, and each other way is one press away", async () => {
  mockApi([REGISTRY]);
  const user = userEvent.setup();
  renderApp({ route: "/sources/add" });
  expect(await screen.findByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByRole("link", { name: "Add from a file" })).toHaveAttribute("href", "/sources/add/file");
  await user.click(screen.getByRole("tab", { name: "File" }));
  expect(screen.getByLabelText(/the \.osp file/i)).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Make one" }));
  expect(screen.getByRole("textbox", { name: "Address of a page" })).toBeInTheDocument();
});

it.each([["make", "Make one"], ["file", "File"], ["nonsense", "List"]])("opens at /sources/add/%s", async (way, tab) => {
  mockApi([REGISTRY]);
  renderApp({ route: `/sources/add/${way}` });
  expect(await screen.findByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
});

it("is for account managers only", async () => {
  const calls = mockApi([REGISTRY, get("/api/profiles", { current: "b", profiles: [{ id: "a", name: "Omar", is_manager: true }, { id: "b", name: "Lina", is_manager: false }], setup_required: false })]);
  renderWithProviders(<AccountProvider><AddSourcesScreen /></AccountProvider>);
  expect(await screen.findByText(/for account managers|account manager/i)).toBeInTheDocument();
  expect(calls.some((call) => call.url.startsWith("/api/registry"))).toBe(false);
});
