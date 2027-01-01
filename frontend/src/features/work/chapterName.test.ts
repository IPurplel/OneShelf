import { expect, it } from "vitest";

import { chapterParts } from "./chapterName";

it.each([
  ["Chapter 7", "7", "7", null],
  ["Chapter 7: The Well", "7", "7", "The Well"],
  ["الفصل 7", "7", "7", null],
  ["الفصل ٧: البئر", "7", "7", "البئر"],
  ["Ch. 12.5 - Interlude", "12.5", "12.5", "Interlude"],
  ["The Well", "7", "7", "The Well"],
  ["Prologue", null, null, "Prologue"],
])("says the number of %j (%j) once", (title, number, expectedNumber, expectedTitle) => {
  expect(chapterParts({ title, number })).toEqual({ number: expectedNumber, title: expectedTitle });
});
