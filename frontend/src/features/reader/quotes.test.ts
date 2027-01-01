import { expect, it } from "vitest";

import { stripTags } from "./epub";
import { paintQuotes, PLACE } from "./quotes";

const HTML = `<h1>The Gate</h1>
<p>Who is
   there? A <em>friend</em> <b>of old</b>.</p>
<p>Who is there? Nobody.</p><aside popover>Who is there?</aside>`;
const TEXT = stripTags(HTML.replace(/<aside.*$/, ""));
const painted = (html: string) => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("mark")].map((mark) => mark.textContent);
const quote = (text: string, from = 0) => ({ text, start: TEXT.indexOf(text, from) });

it("leaves a chapter nothing was kept of as it is", () => {
  expect(paintQuotes(HTML, TEXT, [], null)).toBe(HTML);
});

it("paints the words that were kept, wherever the file breaks its lines and through what is set in italics", () => {
  const words = painted(paintQuotes(HTML, TEXT, [quote("is there? A friend of")], null));
  expect(words.join("").replace(/\s+/g, " ")).toBe("is there? A friend of");
});

it("paints a quote over two paragraphs without touching what is between them", () => {
  const html = paintQuotes(HTML, TEXT, [quote("old.\nWho")], null);
  expect(painted(html)).toEqual(["old", ".", "Who"]);
});

it("takes the words where they were kept when they are there more than once", () => {
  const html = paintQuotes(HTML, TEXT, [quote("Who is there?", 15)], null);
  expect(html).toContain("<p><mark>Who is there?</mark> Nobody.</p>");
  expect(painted(html)).toHaveLength(1);
});

it("finds the nearest when the text has moved, and paints nothing when the words are gone", () => {
  expect(painted(paintQuotes(HTML, TEXT, [{ text: "Nobody.", start: 3 }], null))).toEqual(["Nobody."]);
  expect(painted(paintQuotes(HTML, TEXT, [{ text: "Somebody.", start: 3 }], null))).toEqual([]);
});

it("paints quotes that lie over each other, and marks the place to open at", () => {
  const html = paintQuotes(HTML, TEXT, [quote("Nobody."), quote("there? Nobody", 20)], TEXT.indexOf("Nobody"));
  expect(painted(html).join("|")).toContain("Nobody");
  expect(new DOMParser().parseFromString(html, "text/html").body.textContent).toBe(new DOMParser().parseFromString(HTML, "text/html").body.textContent);
  expect(html).toContain(`id="${PLACE}"`);
});
