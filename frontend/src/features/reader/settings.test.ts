/** What was chosen where, and what each kind of work keeps of its own. */
import { beforeEach, expect, it } from "vitest";

import { chooseForAll, chosenForAll, DEFAULT_SETTINGS, loadSettings, saveSettings } from "./settings";

beforeEach(() => localStorage.clear());

it("opens each kind its own way while nobody has chosen", () => {
  expect(loadSettings("w", "manga")).toMatchObject({ mode: "single", direction: "rtl" });
  expect(loadSettings("w", "comic")).toMatchObject({ mode: "single", direction: "ltr" });
  expect(loadSettings("w", "webtoon")).toMatchObject({ mode: "long_strip" });
});

it("takes one choice for all works as that one choice", () => {
  chooseForAll({ autoNext: true });
  expect(loadSettings("w", "manga")).toMatchObject({ autoNext: true, mode: "single", direction: "rtl" });
  expect(chosenForAll()).toEqual({ autoNext: true });
});

it("lets a choice for all works win over the kind, and a work's own over both", () => {
  chooseForAll({ mode: "double", gap: 20 });
  expect(loadSettings("w", "manga")).toMatchObject({ mode: "double", direction: "rtl", gap: 20 });
  saveSettings("w", { ...DEFAULT_SETTINGS, mode: "long_strip", gap: 0 });
  expect(loadSettings("w", "manga")).toMatchObject({ mode: "long_strip", gap: 0 });
  expect(loadSettings("other", "manga")).toMatchObject({ mode: "double" });
});

it("remembers nothing for all works from a page that belongs to none", () => {
  saveSettings(null, { ...DEFAULT_SETTINGS, mode: "double" });
  expect(loadSettings(null, null)).toEqual(DEFAULT_SETTINGS);
});
