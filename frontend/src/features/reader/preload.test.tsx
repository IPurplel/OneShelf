import { render, screen } from "@testing-library/react";
import { lazy, Suspense } from "react";
import { expect, it, vi } from "vitest";

import { loadReader, readerRoute } from "./preload";

vi.mock("./ReadRoute", () => ({ ReadRoute: () => <p>the reader</p> }));

it("opens the reader without a loading state once its code is here", async () => {
  await loadReader();
  const Reader = lazy(readerRoute);
  render(<Suspense fallback={<p>loading</p>}><Reader /></Suspense>);
  expect(screen.getByText("the reader")).toBeInTheDocument();      // in the first render, not after a promise
});
