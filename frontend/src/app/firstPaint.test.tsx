/**
 * Language, direction and theme stand before the first thing is drawn (asked for 2027-01-01: Arabic on a desktop was
 * drawn left to right and then turned over). The pages decide in a script of their own; it must choose as the app does.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "@/app/theme";
import { I18nProvider } from "@/i18n/i18n";

const read = (name: string) => readFileSync(resolve(__dirname, "../..", name), "utf-8");
const script = (name: string) => /<script>([\s\S]*?)<\/script>/.exec(read(name))![1]!;
const page = document.documentElement;
const state = () => ({ lang: page.lang, dir: page.dir, theme: page.dataset.resolvedTheme });
const forget = () => { for (const name of ["lang", "dir", "data-theme", "data-resolved-theme"]) page.removeAttribute(name); };

beforeEach(() => { window.localStorage.clear(); forget(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); forget(); });

const computer = (language: string, dark: boolean) => {
  vi.spyOn(window.navigator, "language", "get").mockReturnValue(language);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: dark && query.includes("dark"), addEventListener() {}, removeEventListener() {} }));
};

describe.each(["index.html", "public/offline.html"])("%s", (name) => {
  it.each([
    ["the kept choice", "ar", "dark", "en-US", false, { lang: "ar", dir: "rtl", theme: "dark" }],
    ["the kept choice against the computer's", "en", "light", "ar-SA", true, { lang: "en", dir: "ltr", theme: "light" }],
    ["an Arabic browser at a first visit", null, null, "ar-SA", true, { lang: "ar", dir: "rtl", theme: "dark" }],
    ["any other browser at a first visit", null, null, "fr-FR", false, { lang: "en", dir: "ltr", theme: "light" }],
    ["a kept value nobody knows", "xx", "blue", "ar", false, { lang: "ar", dir: "rtl", theme: "light" }],
  ])("decides before drawing as the app does: %s", (_what, language, theme, browser, dark, expected) => {
    computer(browser, dark);
    if (language) window.localStorage.setItem("oneshelf.language", language);
    if (theme) window.localStorage.setItem("oneshelf.theme", theme);
    new Function(script(name))();
    expect(state()).toEqual(expected);
    forget();
    render(<ThemeProvider><I18nProvider>{null}</I18nProvider></ThemeProvider>);
    expect(state()).toEqual(expected);
  });

  it("goes by the computer where nothing may be kept", () => {
    computer("ar-SA", true);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    new Function(script(name))();
    expect(state()).toEqual({ lang: "ar", dir: "rtl", theme: "dark" });
  });

  it("decides in the head, before the styles and the app", () => {
    const html = read(name);
    expect(html.indexOf("<script>")).toBeLessThan(html.indexOf("</head>"));
  });
});
