import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** The way back is drawn up to 899 px, the cover stands beside the chapters from 700 px: between them both are there. */
it("gives the way back a line of its own at every width, so that it never takes the cover's column", () => {
  const everywhere = readFileSync("src/features/work/work.css", "utf8").replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  expect(/\.work__back \{([^}]*)\}/.exec(everywhere)?.[1]).toContain("grid-column: 1 / -1");
});
