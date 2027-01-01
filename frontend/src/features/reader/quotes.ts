import { ENDS_A_LINE } from "./epub";

/** What was kept of a chapter: the words, and where they stand in its text (`Chapter.text`). */
export type Passage = { start: number; text: string };

/** The place in a chapter its frame can be opened at (see `BookFrame`). */
export const PLACE = "kept-place";

const letters = (text: string) => text.replace(/\s+/g, "");

/**
 * Paints the quotes of a chapter into its markup, before the sealed frame gets it: nothing outside can draw in there
 * afterwards, and nothing has to (§27, ledger K3).
 *
 * A quote is known by its place in the chapter's plain text, which differs from the text of the markup in white space
 * only. So both are counted without it. A book that was replaced by another edition may have the words elsewhere: then
 * the nearest are taken, and none when they are gone.
 */
export function paintQuotes(html: string, text: string, quotes: readonly Passage[], place: number | null): string {
  if (quotes.length === 0 && place === null) return html;
  const document_ = new DOMParser().parseFromString(html, "text/html");
  const at = (offset: number) => letters(text.slice(0, offset)).length;
  for (const quote of quotes) {
    const wanted = letters(quote.text);
    const words = wordsOf(document_.body);
    const from = nearest(words.letters, wanted, at(quote.start));
    if (from === null) continue;
    for (const [node, start, end] of partsOf(words.nodes, from, from + wanted.length)) {
      const mark = document_.createElement("mark");
      const painted = node.splitText(start);
      painted.splitText(end - start);
      painted.replaceWith(mark);
      mark.append(painted);
    }
  }
  if (place !== null) {
    const words = wordsOf(document_.body);
    const [first] = partsOf(words.nodes, at(place), at(place) + 1);
    if (first !== undefined) {
      const here = document_.createElement("span");
      here.id = PLACE;
      first[0].splitText(first[1]).before(here);
    }
  }
  return document_.body.innerHTML;
}

/** A piece of text, and how many letters come before it. */
type Piece = { node: Text; before: number };

function wordsOf(body: HTMLElement): { letters: string; nodes: Piece[] } {
  const walk = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Element && node.matches("style, [popover]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const nodes: Piece[] = [];
  let all = "";
  while (walk.nextNode()) {
    if (walk.currentNode.nodeType !== Node.TEXT_NODE) continue;
    nodes.push({ node: walk.currentNode as Text, before: all.length });
    all += letters((walk.currentNode as Text).data);
  }
  return { letters: all, nodes };
}

function nearest(words: string, wanted: string, expected: number): number | null {
  if (wanted === "") return null;
  if (words.startsWith(wanted, expected)) return expected;
  const before = words.lastIndexOf(wanted, expected);
  const after = words.indexOf(wanted, expected);
  if (before < 0 || after < 0) return before < 0 && after < 0 ? null : Math.max(before, after);
  return expected - before <= after - expected ? before : after;
}

/** The pieces of text from one letter to another, with where in each it begins and ends. */
function partsOf(nodes: readonly Piece[], from: number, to: number): [Text, number, number][] {
  return nodes.flatMap(({ node, before }): [Text, number, number][] => {
    const count = letters(node.data).length;
    if (count === 0) {
      // The space between two words of one line; the line breaks of the file between two paragraphs are none.
      const between = before > from && before < to && [node.previousSibling, node.nextSibling].every((side) =>
        side !== null && !(side instanceof Element && side.matches(ENDS_A_LINE)));
      return between ? [[node, 0, node.length]] : [];
    }
    if (before + count <= from || before >= to) return [];
    // Through to the next piece, the space at its edge is part of the quote.
    return [[node, from < before ? 0 : offsetOf(node.data, from - before),
             to > before + count ? node.length : offsetOf(node.data, to - before - 1) + 1]];
  });
}

/** Where in a text its nth letter stands. */
function offsetOf(text: string, nth: number): number {
  let seen = 0;
  for (let offset = 0; offset < text.length; offset += 1) {
    if (/\s/.test(text[offset]!)) continue;
    if (seen === nth) return offset;
    seen += 1;
  }
  return text.length;
}
