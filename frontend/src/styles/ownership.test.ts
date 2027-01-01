import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css"));

/** Style files load with their screens and stay, so a name given twice changes a screen only after another was open. */
it("gives every class one style file of its own", () => {
  const owners = new Map<string, Set<string>>();
  for (const file of files) {
    for (const [, selectors] of readFileSync(join("src", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|[{};])\s*([^{};@]+)\{/g)) {
      for (const selector of selectors!.split(",")) {
        const name = /^\.([\w-]+)$/.exec(selector.trim())?.[1];
        if (name) owners.set(name, (owners.get(name) ?? new Set()).add(file));
      }
    }
  }
  expect(owners.size).toBeGreaterThan(100);
  expect([...owners].filter(([, where]) => where.size > 1).map(([name, where]) => `${name}: ${[...where].join(", ")}`)).toEqual([]);
});
