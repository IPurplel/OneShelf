/** The words themselves: written Arabic in simple words, no dialect, one spelling (asked for 2027-01-01), and nothing missing. */
import { expect, it } from "vitest";

import { STRINGS } from "@/test/strings";

it("has no dialect in its Arabic", () => {
  // «منذ ذلك الحين» is written Arabic; «الحين» for "now" is not.
  const dialect = /(?<![\u0600-\u06FF])((?<!ذلك )الحين|دحين|وش|ايش|إيش|ليش|شلون|وين|خلّصته|خلصت|اللي|علشان|عشان|تبغى|أبغى|ابغى|مره|هذي|مانغا)(?![\u0600-\u06FF])/;
  expect(Object.entries(STRINGS.ar).filter(([, words]) => dialect.test(words))).toEqual([]);
});

it("says everything in both languages, so that neither ever needs the other", () => {
  const counted = /\.(zero|one|two|few|many)$/;      // which forms a count has is the language's own business
  const plain = (words: object) => Object.keys(words).filter((key) => !counted.test(key)).sort();
  expect(plain(STRINGS.ar)).toEqual(plain(STRINGS.en));
  for (const words of [STRINGS.en, STRINGS.ar]) expect(Object.entries(words).filter(([, said]) => said.trim() === "")).toEqual([]);
});
