import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { BOOK_TYPE } from "./settings";
import type { ReaderSettings } from "./settings";
import { paintQuotes, PLACE, type Passage } from "./quotes";

export type BookLook = Pick<ReaderSettings, "bookFont" | "bookSize" | "bookSpacing" | "bookMargins" | "bookTheme">;

const FONTS = Object.keys(BOOK_TYPE.font) as BookLook["bookFont"][];
const SIZES = Object.keys(BOOK_TYPE.size) as BookLook["bookSize"][];
const SPACINGS = Object.keys(BOOK_TYPE.spacing) as BookLook["bookSpacing"][];
const MARGINS = Object.keys(BOOK_TYPE.margins) as BookLook["bookMargins"][];
const THEMES = Object.keys(BOOK_TYPE.theme) as BookLook["bookTheme"][];

const LOOKS: BookLook[] = FONTS.flatMap((bookFont) => SIZES.flatMap((bookSize) => SPACINGS.flatMap((bookSpacing) =>
  MARGINS.flatMap((bookMargins) => THEMES.map((bookTheme) => ({ bookFont, bookSize, bookSpacing, bookMargins, bookTheme }))))));

/** The name of a look inside the frame: its place in the list of all of them. */
export function lookName(look: BookLook): string {
  return `look-${LOOKS.findIndex((known) => (Object.keys(known) as (keyof BookLook)[]).every((key) => known[key] === look[key]))}`;
}

/** What each choice sets. The marker of a look carries one class of each kind. */
const CHOICES: [name: string, rule: string][] = [
  ...FONTS.map((font): [string, string] => [`font-${font}`, `--font: ${BOOK_TYPE.font[font]}`]),
  ...SIZES.map((size): [string, string] => [`size-${size}`, `--size: ${BOOK_TYPE.size[size]}px`]),
  ...SPACINGS.map((spacing): [string, string] => [`spacing-${spacing}`, `--spacing: ${BOOK_TYPE.spacing[spacing]}`]),
  ...MARGINS.map((margins): [string, string] => [`margins-${margins}`,
    `--side: ${BOOK_TYPE.margins[margins].side}; --measure: ${BOOK_TYPE.margins[margins].measure}`]),
  ...THEMES.map((theme): [string, string] => [`theme-${theme}`,
    `color-scheme: ${BOOK_TYPE.theme[theme].scheme}; --ink: ${BOOK_TYPE.theme[theme].ink}; --page: ${BOOK_TYPE.theme[theme].background}`]),
];

const classesOf = (look: BookLook) =>
  `font-${look.bookFont} size-${look.bookSize} spacing-${look.bookSpacing} margins-${look.bookMargins} theme-${look.bookTheme}`;

const MARKERS = LOOKS.map((look, index) => `<i id="look-${index}" class="${classesOf(look)}"></i>`).join("");
const RULES = CHOICES.map(([name, rule]) => `:root:has(> body.${name}), :root:has(> body > [hidden] > .${name}:target) { ${rule}; }`).join("\n      ");

/**
 * The document handed to the sandboxed frame. It carries its own CSP so that even if something survived
 * sanitisation it can neither execute nor fetch: only inline styles and the resources we made. Every style is
 * OneShelf's own: the book supplies the words, never the stylesheet (§27, ledger K3).
 *
 * All looks are in it, and the one named by the address is the one shown. So the look changes without another
 * document, and the browser keeps the line being read where it is: it does that on its own as long as no margin,
 * padding or width of the text itself changes, which is why paragraphs keep fixed margins and the page's sides are
 * the columns of a grid.
 */
export function frameDocument(body: string, direction: "ltr" | "rtl", look: BookLook): string {
  const csp = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'; font-src blob:;";
  return `<!doctype html><html dir="${direction}"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>
      ${RULES}
      html { background: var(--page); color: var(--ink); }
      body { margin: 0; }
      main { display: grid; grid-template-columns: minmax(var(--side), 1fr) minmax(0, var(--measure)) minmax(var(--side), 1fr);
             padding-block: 4vh; font-family: var(--font); font-size: var(--size); line-height: var(--spacing); overflow-wrap: break-word; }
      article { grid-column: 2; min-width: 0; }
      p, ul, ol, dl, pre, figure, blockquote, table, hr, h1, h2, h3, h4, h5, h6 { margin-block: 18px; }
      img { max-width: 100%; height: auto; }
      h1, h2, h3 { line-height: 1.3; }
      mark { background: color-mix(in srgb, #f2b632 32%, var(--page)); color: inherit; }
      #${PLACE} { scroll-margin-block-start: 30vh; }
      button[popovertarget] { all: unset; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; position: relative; }
      button[popovertarget]::after { content: ""; position: absolute; inset: 50% auto auto 50%; translate: -50% -50%; min-width: 44px; width: 100%; height: 44px; }
      button[popovertarget]:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
      [popover] > :is(p, ul, ol, blockquote) { margin-block: 0; }
      [popover] { box-sizing: border-box; inset: auto 0 0; margin: 0 auto; width: min(100%, 720px); max-height: 50vh; overflow: auto;
                  padding: 16px 20px; border: 1px solid color-mix(in srgb, var(--ink) 25%, var(--page)); border-block-end: 0;
                  border-radius: 12px 12px 0 0; background: color-mix(in srgb, var(--ink) 6%, var(--page)); color: var(--ink); overflow-wrap: anywhere; }
    </style></head><body class="${classesOf(look)}"><div hidden>${MARKERS}</div><main><article>${body}</article></main></body></html>`;
}

/**
 * One chapter of a book, in a frame with an empty sandbox: no scripts and no same-origin (§27, ledger K3).
 *
 * Give it a `key` for each chapter. A frame whose document is replaced is sometimes never painted again by Chrome,
 * so a document gets a frame of its own and keeps it. The book's background is under it, so nothing flashes between
 * two of them. A change of look is told to the document that is there (see `frameDocument`). What was selected or
 * pressed in there cannot be known out here, so quotes are taken in `HighlightPane` and come in as part of the markup.
 */
export function BookFrame({ html, text, quotes, place, direction, look, title }: {
  html: string; direction: "ltr" | "rtl"; look: BookLook; title: string;
  /** The plain words of the chapter, and what was kept of them: painted when the chapter is opened. */
  text: string; quotes: readonly Passage[];
  /** Where in `text` to open it; null is the beginning. */
  place: number | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [opened] = useState(() => ({ look: lookName(look), document: frameDocument(paintQuotes(html, text, quotes, place), direction, look) }));
  const shown = useRef(opened.look);
  const loaded = useRef(false);
  const wanted = lookName(look);
  const tell = useCallback(() => {
    if (!loaded.current || shown.current === wanted) return;
    shown.current = wanted;
    // Only the part after # changes, so nothing is loaded and no step is added to the browser's history.
    frame.current?.contentWindow?.location.replace(`about:srcdoc#${wanted}`);
  }, [wanted]);
  useLayoutEffect(tell, [tell]);
  return <iframe ref={frame} className="book__frame" title={title} sandbox="" srcDoc={opened.document}
                 onLoad={() => {
                   loaded.current = true;
                   if (place !== null) frame.current?.contentWindow?.location.replace(`about:srcdoc#${PLACE}`);
                   tell();
                 }} />;
}
