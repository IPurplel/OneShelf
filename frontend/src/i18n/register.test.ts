/** The interface speaks written Arabic: simple words, no dialect, one spelling (asked for 2027-01-01). */
import { expect, it } from "vitest";

import { STRINGS } from "./strings";

it("has no dialect in its Arabic", () => {
  // «منذ ذلك الحين» is written Arabic; «الحين» for "now" is not.
  const dialect = /(?<![\u0600-\u06FF])((?<!ذلك )الحين|دحين|وش|ايش|إيش|ليش|شلون|وين|خلّصته|خلصت|اللي|علشان|عشان|تبغى|أبغى|ابغى|مره|هذي|مانغا)(?![\u0600-\u06FF])/;
  expect(Object.entries(STRINGS.ar).filter(([, words]) => dialect.test(words))).toEqual([]);
});
