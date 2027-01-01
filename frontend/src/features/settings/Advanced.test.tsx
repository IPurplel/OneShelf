import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { Advanced } from "./Advanced";
import { renderWithProviders } from "@/test/render";

it("is named for what is in it, open or closed, and says which", async () => {
  renderWithProviders(<Advanced label="Pages loaded ahead"><p>Inside</p></Advanced>);
  const button = screen.getByRole("button", { name: "Pages loaded ahead" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("Inside")).not.toBeInTheDocument();
  await userEvent.click(button);
  expect(screen.getByRole("button", { name: "Pages loaded ahead" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("Inside")).toBeInTheDocument();
});
