/** §26.17: the choices of the reader, usable where there is no reader. */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";
import { PageSettings } from "./PageSettings";
import { DEFAULT_SETTINGS, type ReaderSettings } from "./settings";

function Host({ ofWork }: { ofWork?: boolean }) {
  const [settings, setSettings] = useState<ReaderSettings>({ ...DEFAULT_SETTINGS, mode: "single", direction: "rtl" });
  return <PageSettings settings={settings} ofWork={ofWork} onChange={(update) => setSettings({ ...settings, ...update })} />;
}

it("offers the same choices on their own, and only what belongs to the chosen way", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Host />);
  expect(screen.getByRole("radio", { name: "One page" })).toBeChecked();
  await user.click(screen.getByRole("radio", { name: "Two pages" }));
  expect(screen.getByRole("switch", { name: /first page alone/i })).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: /shift the pairs/i })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Long strip" }));
  expect(screen.queryByRole("radiogroup", { name: "Direction" })).toBeNull();
  expect(screen.getByRole("slider", { name: "Space between pages" })).toBeInTheDocument();
});

it("shifts the pairs of one work, and never of all of them", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Host ofWork />);
  await user.click(screen.getByRole("radio", { name: "Two pages" }));
  expect(screen.getByRole("switch", { name: /shift the pairs/i })).toBeInTheDocument();
});
