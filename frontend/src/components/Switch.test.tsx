/** A switch says what it switches: beside it, or to those who hear it when the row it stands in already shows it. */
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";
import { Switch } from "./Switch";

it("keeps its name when the words beside it are left out", () => {
  renderWithProviders(<Switch label="arXiv" hideLabel on onChange={() => {}} />);
  expect(screen.getByRole("switch", { name: "arXiv" })).toBeChecked();
  expect(screen.queryByText("arXiv")).toBeNull();
});
