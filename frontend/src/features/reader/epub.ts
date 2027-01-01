import { unzipSync } from "fflate";

/**
 * A small EPUB reader (Master §26.22) with isolation as its first concern (§27, ledger K3).
 *
 * Chapter markup is untrusted: it is parsed, stripped of anything executable or off-book, and only then
 * handed to a sandboxed frame with no scripts and an opaque origin. Resources are resolved inside the
 * book itself, so a document can never reach the network, the session, or any application action. Images go
 * in as data: URLs: the opaque-origin frame may not load the app's blob: URLs (Chromium refuses them, and
 * every cover and illustration showed broken), while its CSP has always allowed data: images.
 */

export type SpineItem = { id: string; href: string; title: string; characters: number };

export type Chapter = { href: string; html: string; text: string; direction?: "ltr" | "rtl" };

export type Epub = {
  title: string;
  language: string | null;
  creator: string | null;
  direction?: "ltr" | "rtl";
  spine: SpineItem[];
  chapter: (index: number) => Promise<Chapter>;
  characters: number;
  close: () => void;
};

const TEXT = new TextDecoder("utf-8");

const REMOVED_TAGS = ["script", "iframe", "frame", "object", "embed", "link", "meta", "base", "form"];
const SHOWN_LINKS = /^(?:https?:|mailto:)/i;
/** A link is a note's when the book says so, or when it is no more than its number or sign. */
const NOTE_SIGN = /^[\s\d٠-٩۰-۹()[\]{}.*†‡§¶]{1,8}$/;
/** More words than this are a part of the book, not a note. */
const NOTE_LONGEST = 3000;

export function directionFromLanguage(language: string | null): "ltr" | "rtl" | null {
  if (!language || /^(und|mul|zxx)(-|$)/i.test(language)) return null;
  return /^(ar|fa|he|ur|ps|sd|yi)(-|$)/i.test(language) ? "rtl" : "ltr";
}

function parse(xml: string): Document {
  return new DOMParser().parseFromString(xml, "application/xml");
}

function resolveHref(base: string, href: string): string {
  const parts = base.split("/").slice(0, -1);
  for (const segment of href.split("/")) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

/**
 * Remove everything a document could act with. `resource` resolves a book-relative path to a URL we
 * created ourselves; anything it cannot resolve is dropped rather than left pointing outward.
 *
 * No link is left either: in its sealed frame one could only put another document in the place of the chapter. What a
 * link leads to is laid in the chapter instead, and the browser shows it at a press, without any script: the words of
 * a note (`note` gives them, already sanitised), or the address of a page elsewhere, to be read and copied.
 */
export function sanitiseDocument(html: string, resource: (href: string) => string | null,
                                 note: (href: string) => string | null = () => null): string {
  const document_ = new DOMParser().parseFromString(html, "text/html");

  for (const tag of REMOVED_TAGS) {
    for (const element of Array.from(document_.getElementsByTagName(tag))) element.remove();
  }

  const walk = document_.createTreeWalker(document_, NodeFilter.SHOW_ELEMENT);
  const elements: Element[] = [];
  while (walk.nextNode()) elements.push(walk.currentNode as Element);

  for (const link of document_.querySelectorAll("a")) {
    const href = link.getAttribute("href")?.trim() ?? "";
    for (const name of ["href", "xlink:href"]) link.removeAttribute(name);
    const signed = /\bnoteref\b/.test(`${link.getAttribute("epub:type")} ${link.getAttribute("role")}`) || NOTE_SIGN.test(link.textContent ?? "");
    const shown = SHOWN_LINKS.test(href) ? addressOf(href) : signed ? note(href) : null;
    if (shown !== null) opens(link, shown);
  }

  for (const element of elements) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();

      if (name.startsWith("on")) {                       // no event handlers, ever
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style" && /expression|url\s*\(/i.test(value)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (["href", "src", "xlink:href", "poster", "data", "srcset"].includes(name)) {
        if (/^\s*javascript:/i.test(value)) {
          element.removeAttribute(attribute.name);
          continue;
        }
        const absolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//");
        if (absolute) {                                  // nothing is fetched from outside the book
          element.removeAttribute(attribute.name);
          continue;
        }
        const resolved = resource(value);
        if (resolved === null) element.removeAttribute(attribute.name);
        else element.setAttribute(attribute.name, resolved);
      }
    }
  }
  return document_.body?.innerHTML ?? "";
}

/** Notes may hold links of their own, so what is opened is counted across all of them. */
let opened = 0;

/** Puts a button in the place of a link, and what it shows at the end of the chapter. */
function opens(link: Element, shown: string): void {
  const document_ = link.ownerDocument;
  const words = document_.createElement("aside");
  opened += 1;
  words.id = `opens-${opened}`;
  words.setAttribute("popover", "");
  words.innerHTML = shown;
  const button = document_.createElement("button");
  button.type = "button";
  button.setAttribute("popovertarget", words.id);
  button.append(...link.childNodes);
  link.replaceWith(button);
  document_.body.append(words);
}

function addressOf(href: string): string {
  const address = document.createElement("p");
  address.dir = "ltr";
  address.textContent = href.replace(/^mailto:/i, "");
  return address.outerHTML;
}

/** The words a link leads to when they are a note: its line or paragraph, without the way back to the text. */
function noteIn(document_: Document, id: string): Element | null {
  const target = document_.getElementById(id);
  const whole = target?.closest("li, aside, p, dd, blockquote, td") ?? target;
  if (!whole || whole.matches("body, section, article, h1, h2, h3, h4, h5, h6") || (whole.textContent ?? "").length > NOTE_LONGEST) return null;
  const words = whole.cloneNode(true) as Element;
  for (const back of words.querySelectorAll("a[href*='#']")) if (!/\p{L}/u.test(back.textContent ?? "")) back.remove();
  return /\p{L}|\d/u.test(words.textContent ?? "") ? words : null;
}

export async function openEpub(data: ArrayBuffer): Promise<Epub> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data));
  } catch {
    throw new Error("This file is not an EPUB.");
  }

  const container = files["META-INF/container.xml"];
  if (container === undefined) throw new Error("This EPUB has no container: it may be damaged.");
  const rootPath = parse(TEXT.decode(container)).querySelector("rootfile")?.getAttribute("full-path");
  if (!rootPath || files[rootPath] === undefined) throw new Error("This EPUB has no package document.");

  const opf = parse(TEXT.decode(files[rootPath]!));
  const manifest = new Map<string, string>();
  for (const item of Array.from(opf.getElementsByTagName("item"))) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, resolveHref(rootPath, href));
  }

  // Chapter names come from the book's own table of contents, not from manifest ids.
  const titles = tableOfContents(opf, manifest, files, rootPath);

  const spine: SpineItem[] = [];
  for (const reference of Array.from(opf.getElementsByTagName("itemref"))) {
    const id = reference.getAttribute("idref");
    const href = id ? manifest.get(id) : undefined;
    if (!id || href === undefined || files[href] === undefined) continue;
    const raw = TEXT.decode(files[href]!);
    const text = stripTags(raw);
    spine.push({ id, href, title: titles.get(href) ?? firstHeading(raw) ?? id, characters: text.length });
  }

  const urls: string[] = [];
  const images = new Map<string, string>();
  const resourceUrl = (base: string) => (href: string): string | null => {
    const path = resolveHref(base, href.split("#")[0] ?? "");
    const bytes = files[path];
    if (bytes === undefined) return null;
    const type = mediaTypeFor(path);
    if (type.startsWith("image/")) {
      let url = images.get(path);
      if (url === undefined) {
        url = `data:${type};base64,${base64(bytes)}`;
        images.set(path, url);
      }
      return url;
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    urls.push(url);
    return url;
  };

  const noteFrom = (base: string) => (href: string): string | null => {
    const [file = "", id = ""] = href.split("#");
    const path = file === "" ? base : resolveHref(base, file);
    if (id === "" || files[path] === undefined) return null;
    const words = noteIn(new DOMParser().parseFromString(TEXT.decode(files[path]), "text/html"), plainId(id));
    return words === null ? null : sanitiseDocument(words.innerHTML, resourceUrl(path));
  };

  const meta = (tag: string): string | null => {
    const element = Array.from(opf.getElementsByTagName("*")).find((node) => node.localName === tag);
    return element?.textContent?.trim() ?? null;
  };

  const language = meta("language");
  return {
    title: meta("title") ?? "Untitled",
    language,
    creator: meta("creator"),
    direction: directionFromLanguage(language) ?? undefined,
    spine,
    characters: spine.reduce((total, item) => total + item.characters, 0),
    chapter: async (index: number): Promise<Chapter> => {
      const item = spine[index];
      if (item === undefined) throw new Error("There is no such chapter in this book.");
      const raw = TEXT.decode(files[item.href]!);
      const document_ = new DOMParser().parseFromString(raw, "text/html");
      const declared = document_.documentElement.getAttribute("dir") ?? document_.body?.getAttribute("dir");
      const direction = declared === "ltr" || declared === "rtl" ? declared : undefined;
      return { href: item.href, html: sanitiseDocument(raw, resourceUrl(item.href), noteFrom(item.href)), text: stripTags(raw), direction };
    },
    close: () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.length = 0;
      images.clear();
    },
  };
}

function plainId(id: string): string {
  try { return decodeURIComponent(id); } catch { return id; }
}

/** EPUB 3 nav documents and EPUB 2 NCX both map a chapter file to the name a reader should see. */
function tableOfContents(opf: Document, manifest: Map<string, string>, files: Record<string, Uint8Array>,
                         rootPath: string): Map<string, string> {
  const titles = new Map<string, string>();
  const navId = Array.from(opf.getElementsByTagName("item"))
    .find((item) => (item.getAttribute("properties") ?? "").split(/\s+/).includes("nav"))?.getAttribute("id");
  const ncxId = opf.querySelector("spine")?.getAttribute("toc");

  const navPath = navId ? manifest.get(navId) : undefined;
  if (navPath && files[navPath]) {
    const nav = new DOMParser().parseFromString(TEXT.decode(files[navPath]), "text/html");
    for (const anchor of Array.from(nav.getElementsByTagName("a"))) {
      const href = anchor.getAttribute("href");
      const label = anchor.textContent?.trim();
      if (href && label) titles.set(resolveHref(navPath, href.split("#")[0] ?? ""), label);
    }
  }

  const ncxPath = ncxId ? manifest.get(ncxId) : undefined;
  if (ncxPath && files[ncxPath]) {
    const ncx = parse(TEXT.decode(files[ncxPath]));
    for (const point of Array.from(ncx.getElementsByTagName("navPoint"))) {
      const href = point.getElementsByTagName("content")[0]?.getAttribute("src");
      const label = point.getElementsByTagName("text")[0]?.textContent?.trim();
      if (href && label) titles.set(resolveHref(ncxPath, href.split("#")[0] ?? ""), label);
    }
  }
  void rootPath;
  return titles;
}

function firstHeading(html: string): string | null {
  const document_ = new DOMParser().parseFromString(html, "text/html");
  for (const tag of ["h1", "h2", "h3", "title"]) {
    const text = document_.getElementsByTagName(tag)[0]?.textContent?.trim();
    if (text) return text;
  }
  return null;
}

export const ENDS_A_LINE = "p, div, li, h1, h2, h3, h4, h5, h6, blockquote, tr, br, hr, section, article, figcaption, pre, dt, dd";

/** The words of a chapter, each paragraph on a line of its own. */
export function stripTags(html: string): string {
  const document_ = new DOMParser().parseFromString(html, "text/html");
  for (const tag of ["script", "style"]) {
    for (const element of Array.from(document_.getElementsByTagName(tag))) element.remove();
  }
  // The line breaks of the file itself mean nothing; the ends of its paragraphs do.
  const words = document_.createTreeWalker(document_.body, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) words.currentNode.nodeValue = (words.currentNode.nodeValue ?? "").replace(/\s+/g, " ");
  for (const element of document_.body.querySelectorAll(ENDS_A_LINE)) element.after("\n");
  return (document_.body.textContent ?? "").replace(/ *\n\s*/g, "\n").trim();
}

/** Base64 of a book's bytes, in slices small enough for String.fromCharCode's argument limit. */
function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

function mediaTypeFor(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  const types: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    svg: "image/svg+xml", css: "text/css", otf: "font/otf", ttf: "font/ttf", woff: "font/woff", woff2: "font/woff2",
  };
  return types[extension] ?? "application/octet-stream";
}
