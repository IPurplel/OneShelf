/** What a reader chose before there were accounts belongs to the first one, and is moved there once. */
import { afterEach, expect, it, vi } from "vitest";

import { setAccount } from "@/api/account";
import { moveOldKeys, personal } from "./storage";

afterEach(() => { setAccount(null); vi.restoreAllMocks(); });

it("moves the old choices to the first account, without touching what belongs to the device or is newer", () => {
  localStorage.setItem("oneshelf.reader.mode", "pages");
  localStorage.setItem("oneshelf.reader.novel", "large");
  localStorage.setItem("oneshelf.first.reader.novel", "small");
  localStorage.setItem("oneshelf.language", "ar");
  moveOldKeys();
  moveOldKeys();
  expect(personal.get("reader.mode")).toBe("pages");
  expect(personal.get("reader.novel")).toBe("small");
  expect(localStorage.getItem("oneshelf.reader.mode")).toBeNull();
  expect(localStorage.getItem("oneshelf.reader.novel")).toBeNull();
  expect(localStorage.getItem("oneshelf.language")).toBe("ar");
  setAccount("p2");
  expect(personal.get("reader.mode")).toBeNull();
});

it("keeps working where nothing can be stored", () => {
  for (const method of ["getItem", "setItem", "removeItem"] as const)
    vi.spyOn(Object.getPrototypeOf(localStorage) === Object.prototype ? localStorage : Storage.prototype, method).mockImplementation(() => { throw new DOMException("blocked"); });
  expect(personal.get("view")).toBeNull();
  expect(() => { personal.set("view", "list"); personal.remove("view"); moveOldKeys(); }).not.toThrow();
});
