import { personal } from "@/lib/storage";

export type ReaderMode = "long_strip" | "single" | "double";
export type BookFont = "serif" | "sans";
export type BookSize = "smaller" | "normal" | "larger" | "largest";
export type BookSpacing = "tight" | "normal" | "loose";
export type BookMargins = "narrow" | "normal" | "wide";
export type BookTheme = "paper" | "sepia" | "dark" | "night";
export type PdfFit = "width" | "page" | "custom";
export type ReaderDirection = "ltr" | "rtl" | "vertical";
export type ReaderFit = "smart" | "width" | "height" | "original";
export type ReaderBackground = "black" | "dark" | "white";
/** A page as delivered, or with its colours inverted (light text on black) for reading in the dark. */
export type PageColors = "original" | "inverted";
export type ReaderControls = "smart" | "minimal";
export type ReaderTransition = "instant" | "slide" | "fade";

export type ReaderSettings = {
  mode: ReaderMode;
  direction: ReaderDirection;
  fit: ReaderFit;
  background: ReaderBackground;
  pageColors: PageColors;
  /** A warm, dimmer page for reading at night: switched on by the reader, never by the clock. */
  nightLight: boolean;
  /** At the end of a chapter, go on to the next after a short countdown the reader can stop. */
  autoNext: boolean;
  /** §26.3: Smart shows the controls on interaction; Minimal keeps them away until summoned. */
  controls: ReaderControls;
  transition: ReaderTransition;
  gap: number;
  /** §26.8: the first page stands alone, so every spread after it lines up. */
  coverAlone: boolean;
  /** §26.8: manual Shift Pairing, for a book with an extra single page somewhere in the middle. */
  shiftPairing: boolean;
  /** §26.22a: how a book reads. Applied by OneShelf's own stylesheet, never by the book. */
  bookFont: BookFont;
  bookSize: BookSize;
  bookSpacing: BookSpacing;
  bookMargins: BookMargins;
  bookTheme: BookTheme;
  /** §26.22b: how a PDF page is scaled. */
  pdfFit: PdfFit;
  pdfZoom: number;
};

export const DEFAULT_SETTINGS: ReaderSettings = {
  mode: "long_strip", direction: "ltr", fit: "smart", background: "black", pageColors: "original", nightLight: false, autoNext: false, controls: "smart", transition: "slide", gap: 8,
  coverAlone: true, shiftPairing: false,
  bookFont: "serif", bookSize: "normal", bookSpacing: "normal", bookMargins: "normal", bookTheme: "paper",
  pdfFit: "width", pdfZoom: 1,
};

/** What a kind of work is made for: a manga's pages lie right to left, a webtoon is one long strip (the default). */
const BY_KIND: Partial<Record<string, Partial<ReaderSettings>>> = {
  manga: { mode: "single", direction: "rtl" },
  comic: { mode: "single" },
};

const FOR_ALL = "reader.global";

function stored(key: string): Partial<ReaderSettings> {
  try {
    return JSON.parse(personal.get(key) ?? "{}") as Partial<ReaderSettings>;
  } catch {
    return {};      // A remembered preference is a convenience: one that cannot be read is not an error.
  }
}

/**
 * Settings precedence (Master §26.17): session → work → content type → for all works → what the kind is made
 * for. Each level says only what was chosen there, so a black background for everything leaves a manga its direction.
 */
export function loadSettings(workId: string | null, contentType: string | null): ReaderSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(contentType === null ? undefined : BY_KIND[contentType]),
    ...stored(FOR_ALL),
    ...(contentType === null ? undefined : stored(`reader.type.${contentType}`)),
    ...(workId === null ? undefined : stored(`reader.work.${workId}`)),
  };
}

/** How one work is read. Without a work there is nothing to remember it for. */
export function saveSettings(workId: string | null, settings: ReaderSettings): void {
  if (workId !== null) personal.set(`reader.work.${workId}`, JSON.stringify(settings));
}

/** What was chosen for every work that has no choice of its own, and nothing else. */
export const chosenForAll = (): Partial<ReaderSettings> => stored(FOR_ALL);
export function chooseForAll(choices: Partial<ReaderSettings>): void {
  personal.set(FOR_ALL, JSON.stringify(choices));
}

/** The numbers behind the named sizes, kept here so the frame and the panel cannot disagree. */
export const BOOK_TYPE = {
  font: { serif: 'Georgia, "Noto Naskh Arabic", serif', sans: 'system-ui, "Noto Naskh Arabic", sans-serif' },
  size: { smaller: 16, normal: 18, larger: 21, largest: 24 },
  spacing: { tight: 1.45, normal: 1.7, loose: 2 },
  // The least room at each side, and the longest line: a wide screen has room enough, there the line gets shorter.
  margins: {
    narrow: { side: "4vw", measure: "50rem" }, normal: { side: "6vw", measure: "42rem" }, wide: { side: "12vw", measure: "34rem" },
  },
  theme: {
    paper: { background: "#fffdf8", ink: "#1c1b18", scheme: "light" },
    sepia: { background: "#f4ecd8", ink: "#3a2f21", scheme: "light" },
    dark: { background: "#16181a", ink: "#d9d6cf", scheme: "dark" },
    // Warm amber on dark brown: little blue light, for reading in the dark (chosen by the reader).
    night: { background: "#1b1611", ink: "#e6c9a2", scheme: "dark" },
  },
} as const;
