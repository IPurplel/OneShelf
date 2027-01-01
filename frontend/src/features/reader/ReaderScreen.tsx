import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { connection, useOnReturn, useReachable } from "@/api/connection";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import type { WorkDetails } from "@/api/types";
import { useI18n } from "@/i18n/i18n";
import { personal } from "@/lib/storage";
import { languageName } from "@/i18n/language";
import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { Button, IconButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Menu, type MenuEntry } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { useChapterName } from "@/features/work/chapterName";
import { sourceLabel } from "@/features/work/tracks";
import { useBulkDownload } from "@/features/work/useBulkDownload";
import { BackToWork } from "./BackToWork";
import { ChaptersSheet } from "./ChaptersSheet";
import { EndOfUnit } from "./EndOfUnit";
import { neighbours } from "./neighbours";
import { BottomBar, ChapterStep, TopBar } from "./ReaderBars";
import { SettingsPanel } from "./SettingsPanel";
import { SourceSwitch, type Alternative } from "./SourceSwitch";
import { loadSettings, saveSettings } from "./settings";
import type { ReaderSettings } from "./settings";
import { readerLink, workLink } from "./links";
import { useProgress } from "./useProgress";
import { useEngagement } from "./useEngagement";
import { useChapterPages } from "./useChapterPages";
import { PagePreloads } from "./pagePreloads";
import { PageFrame } from "./PageFrame";
import { Failed, PageWaiting } from "./ReaderWaiting";
import { chapters, openingSlot, type Page } from "./chapterMemory";
import { readAhead } from "./readAhead";

type ReaderDefaults = { preload_next: number; preload_previous: number };

/** Until the library answers, the Master's own numbers (§26.18); the registry stays the source. */
const PRELOAD: ReaderDefaults = { preload_next: 15, preload_previous: 4 };

/** A page's height before one has been measured — only ever used to size the spacers (§26.6). */
const ESTIMATED_PAGE = 1200;

/** The server reads this many pages ahead at a time, so it is told again after a few turns and not at each. */
const READ_AHEAD_STEP = 3;
/**
 * How many first pages of the next chapter the server gets ready before the far end of this one. This browser takes
 * as many near the end and not more, so that it asks for what the server has or is getting anyway.
 */
const NEXT_PAGES = 2;
/** The next chapter is warmed once the next page of this one is here, or after this long when it is not. */
const WARM_NEXT_MS = 5000;
/**
 * The pages that go before the next chapter's first one; the rest of the band waits until that one is here. What
 * comes next is one of two things, the next page or the next chapter: the server's own read-ahead keeps this order.
 */
const NEAR_PAGES = 1;
const NO_PAGES: Page[] = [];

/** Where a chapter was left, as this visit remembers it; the library's own answer always follows (§26.15). */
const remembered = (unitId: string) => ({
  recall: () => chapters.progress(unitId),
  remember: (state: Parameters<typeof chapters.rememberProgress>[1]) => chapters.rememberProgress(unitId, state),
});

const IDLE_MS = 3000;
/** A tap this soon after the bars went, where one of them was, was meant for the bar. */
const LATE_MS = 800;
const ZOOM_STEP = 1.25;
const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
const SWIPE_MIN = 60;

/** §26.24: guidance is one-time. A blocked storage read means it has not been seen, never an error. */
const HINT_KEY = "reader.hint.centre";
const ZONES_HINT_KEY = "reader.hint.zones";
/** The mouse calls the bars from the edges they come from, so that it can rest on the page. */
const EDGE = 110;
const atEdge = (y: number) => y < EDGE || y > window.innerHeight - EDGE;
/** How much of the screen a key scrolls in a strip, where a page can be taller than the screen. */
const LINE = 0.2, SCREENFUL = 0.85;

function hintSeen(key = HINT_KEY): boolean {
  return personal.get(key) === "seen";
}

function rememberHint(key = HINT_KEY): void {
  personal.set(key, "seen");
}

/** A finger, not a mouse: only there do the page's thirds become buttons. */
function coarsePointer(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && Boolean(window.matchMedia("(pointer: coarse)").matches);
}

/** Typing into a control is not reading: its keys belong to the control. */
function typingInto(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));
}

/** A press on something in the page that has its own answer, such as Try again. */
const onControl = (target: EventTarget) => (target as HTMLElement).closest("button, a, input, label, select, textarea") !== null;

/** Which of the page's thirds was pressed. */
function thirdOf(event: React.MouseEvent<HTMLElement>): "left" | "middle" | "right" {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  const x = width > 0 ? (event.clientX - left) / width : 0.5;
  return x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "middle";
}

/** Space on a button presses the button. */
const pressing = (event: KeyboardEvent) => event.key === " " && event.target instanceof Element && event.target.closest("button, a") !== null;

const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value.toFixed(3))));

/**
 * The Sequential Reader (Master §26).
 *
 * Content first: three layers only — content, reading controls, and advanced actions behind More. The
 * controls auto-hide when idle but never while a panel is open, progress is written with the revision
 * this tab last saw, and the end of a unit offers the *next unit in Source Track order*, never
 * "chapter + 1" (INV-24).
 */
export function ReaderScreen({ unitId, workId, trackId, details: givenDetails, onPagesFailed, onRefreshWork }: {
  unitId?: string; workId?: string; trackId?: string;
  /** The Work as the route already read it: passed down so it is not asked for a second time. */
  details?: WorkDetails;
  /** The chapter's page list could not be had: what the route took this chapter for may be wrong. */
  onPagesFailed?: () => void;
  onRefreshWork?: () => void;
}) {
  const params = useParams();
  const [search] = useSearchParams();
  const id = unitId ?? params.unitId ?? "";
  const work = workId ?? search.get("work") ?? "";
  const track = trackId ?? search.get("track");
  const { t, language, direction: page, number, errorText } = useI18n();
  const names = useChapterName();

  // Layout effects, so the memory is this Work's and this chapter's before anything is asked for or painted.
  useLayoutEffect(() => chapters.hold(work), [work]);
  useLayoutEffect(() => {
    chapters.read(id);
    return () => chapters.leave(id);
  }, [id]);
  const { pages: heldPages, error: pageError, reload: reloadPages } = useChapterPages(id);
  const { data: fetchedDetails } = useResource<WorkDetails>(`/api/works/${work}`, track ? { track_id: track } : undefined,
                                                            { skip: givenDetails !== undefined });
  const details = givenDetails ?? fetchedDetails;
  const { data: readerDefaults } = useResource<ReaderDefaults>("/api/reader/settings");
  const pages = heldPages ?? NO_PAGES;

  const [settings, setSettings] = useState<ReaderSettings>(() =>
    loadSettings(details?.work.id ?? null, details?.work.content_type ?? null));
  const [settingsOf, setSettingsOf] = useState(`${details?.work.id}:${details?.work.content_type}`);
  const [panel, setPanel] = useState<null | "contents" | "settings" | "source">(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [summoned, setSummoned] = useState(false);
  const [hint, setHint] = useState(false);
  const [loaded, setLoaded] = useState<Set<number>>(new Set());
  const [readyUnit, setReadyUnit] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [atEnd, setAtEnd] = useState(false);
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const [pageRetries, setPageRetries] = useState<Map<number, number>>(new Map());
  const [, rerenderPreloads] = useState(0);
  const preloads = useRef<PagePreloads | null>(null);
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [repairing, setRepairing] = useState(false);
  const [repairProblem, setRepairProblem] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  /** The button More was opened from, while it is open. */
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [zonesHint, setZonesHint] = useState(false);
  const narrow = useMediaQuery(MOBILE_QUERY);
  const pointerKind = useRef<string>("mouse");
  const indexRef = useRef(0);
  const root = useRef<HTMLDivElement | null>(null);
  /** Going from control to control with Tab, until another key or a press says otherwise. */
  const tabbing = useRef(false);
  const hand = useHand();
  const barsWent = useRef(0);
  const stage = useRef<HTMLDivElement | null>(null);
  const touch = useRef<{ x: number; y: number; spread: number | null } | null>(null);
  const { record, flush, stored, settled } = useProgress(id, remembered);
  const interacted = useRef(false);
  const { engage, flush: flushEngagement } = useEngagement(id);
  const leave = useCallback(() => {
    flush();
    if (work) void flushEngagement().then(() => api.post(`/api/reader/works/${work}/leave`, {})).catch(() => {});
  }, [flush, flushEngagement, work]);
  /** The chapter these page-level states belong to, and where it was opened: null until it can be shown. */
  const [shownId, setShownId] = useState(id);
  const [opened, setOpened] = useState<{ slot: number; revision: number } | null>(null);
  const moved = useRef(false);
  const [scrollTo, setScrollTo] = useState<number | null>(null);
  const [pageHeight, setPageHeight] = useState(ESTIMATED_PAGE);
  /** How tall each page of this chapter turned out to be, so its place is right when it is scrolled back to. */
  const [heights, setHeights] = useState<Map<number, number>>(new Map());
  const heightAnchor = useRef<{ node: HTMLElement; offset: number } | null>(null);
  const navigate = useNavigate();
  const approximate = search.get("approx");

  const units = useMemo(() => details?.units ?? [], [details]);
  const unit = units.find((candidate) => candidate.id === id) ?? null;
  const selectedTrack = details?.tracks.find(candidate => candidate.id === (track ?? details.selected_track_id));
  const source = selectedTrack
    ? t("work.track.from", { language: languageName(selectedTrack.language, language), source: sourceLabel(selectedTrack) }) : null;
  const canDownload = selectedTrack !== undefined && selectedTrack.can_download !== false;
  const { next, previous } = useMemo(() => neighbours(units, id), [units, id]);
  const bulk = useBulkDownload(units);
  const title = details?.work.title ?? "";
  const unitName = unit === null ? "" : names.full(unit);

  /** Which way the pages lie, for everything that follows them; what goes down lies across as the interface does. */
  const along = settings.mode === "long_strip" || settings.direction === "vertical" ? page : settings.direction;

  const settingsKey = `${details?.work.id}:${details?.work.content_type}`;
  if (settingsOf !== settingsKey) {
    setSettingsOf(settingsKey);
    setSettings(loadSettings(details?.work.id ?? null, details?.work.content_type ?? null));
  }

  const changeSettings = useCallback((update: Partial<ReaderSettings>) => {
    setSettings((current) => {
      const merged = { ...current, ...update };
      saveSettings(details?.work.id ?? null, merged);
      return merged;
    });
  }, [details?.work.id]);

  /**
   * Controls auto-hide when idle, and never while a panel is open (§26.3).
   *
   * Minimal goes further: the bars start hidden and stay hidden until they are summoned, so a drifting
   * mouse cannot bring them back — only the centre zone, its keyboard equivalent, or opening a panel.
   */
  useEffect(() => {
    if (panel !== null || more !== null) {
      setControlsVisible(true);
      return;
    }
    if (settings.controls === "minimal" && !summoned) {
      setControlsVisible(false);
      if (!hintSeen()) {
        setHint(true);
        rememberHint();
      }
      return;
    }
    if (!controlsVisible) return;
    let timer: ReturnType<typeof setTimeout>;
    const rest = (wait: number) => {
      timer = setTimeout(() => {
        // Not from under the key, the mouse or the finger that is at them: their time begins after the last touch.
        if (hand.near() || (tabbing.current && document.activeElement?.closest(".reader__bar"))) { rest(IDLE_MS); return; }
        const left = hand.lastAt() + IDLE_MS - Date.now();
        if (left > 0) { rest(left); return; }
        barsWent.current = Date.now();
        setControlsVisible(false);
        setSummoned(false);
      }, wait);
    };
    rest(IDLE_MS);
    return () => clearTimeout(timer);
  }, [panel, more, controlsVisible, index, settings.controls, summoned, hand]);

  /**
   * One reader serves every unit, so what belongs to a unit leaves with it.
   *
   * The route keeps this component mounted while the unit changes, and page-level state that outlived
   * its unit showed the previous chapter's failures and its end-of-unit card over a chapter that had
   * only just opened (I-20). It is dropped while rendering, so not even one frame mixes two chapters.
   */
  if (shownId !== id) {
    setShownId(id);
    setOpened(null);
    setFailed(new Set());
    setRepairProblem(null);
    setPageRetries(new Map());
    setSkipped(new Set());
    setLoaded(new Set());
    setHeights(new Map());
    setAtEnd(false);
    setScrollTo(null);
    // A new unit starts at its own beginning; where it is resumed to is decided by the library, below.
    indexRef.current = 0;
    setIndex(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setPanel(null);
    setMore(null);
    interacted.current = false;
    moved.current = false;
  }

  /**
   * Resume where this unit was left (§26.15).
   *
   * The position comes from the library, so it is the same on every device; it writes nothing, which is what
   * keeps a resume from overwriting a newer tab (§26.23). A locator from an older catalog can point past the
   * end, so it is clamped rather than trusted. No page is shown before the position is known, so the first page
   * never flashes by on the way to the right one; the last known position of this visit is used at once, and a
   * newer one from the library still moves the reader as long as they have not moved themselves.
   */
  const newer = opened !== null && stored !== null && stored.revision > opened.revision && !moved.current;
  if (shownId === id && pages.length > 0 && ((opened === null && settled) || newer)) {
    // Arriving from another source: the position is the fraction that was read there, applied to this
    // unit's own length. It is approximate, it says so on screen, and no page is matched to any page.
    const fraction = approximate === null ? NaN : Math.min(1, Math.max(0, Number(approximate)));
    const slot = Number.isFinite(fraction) ? Math.round(fraction * (pages.length - 1)) : openingSlot(stored, pages.length);
    if (opened === null || slot !== index) {
      indexRef.current = slot;
      setIndex(slot);
      setScrollTo(slot);
    }
    setOpened({ slot, revision: stored?.revision ?? -1 });
  } else if (shownId === id && pages.length > 0 && index >= pages.length) {
    // The list was asked for again and came back shorter: the last page there is, never an empty screen.
    indexRef.current = pages.length - 1;
    setIndex(pages.length - 1);
  }

  // In Long Strip every page is on screen, so resuming means bringing that page into view.
  useLayoutEffect(() => {
    if (scrollTo === null) return;
    // The stage outlives its chapters, so a chapter that starts at its beginning is put there too.
    if (scrollTo === 0) stage.current?.scrollTo?.({ top: 0, behavior: "instant" });
    const target = stage.current?.querySelector(`[data-page-slot="${scrollTo}"]`);
    // The resume needs no guard against its own scroll: the position is read from the pages, so the
    // scroll it causes resolves to the slot that was just restored and changes nothing.
    // A virtualized jump must be immediate: intermediate smooth-scroll events
    // replace the target window while its images are still changing height.
    if (scrollTo > 0) (target as HTMLElement | null)?.scrollIntoView?.({ block: "start", behavior: "instant" });
    setScrollTo(null);
  }, [scrollTo, index]);

  useLayoutEffect(() => {
    const anchor = heightAnchor.current;
    heightAnchor.current = null;
    const container = stage.current;
    if (!anchor || !container || !container.contains(anchor.node) || settings.mode !== "long_strip") return;
    const offset = anchor.node.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + offset - anchor.offset, behavior: "instant" });
  }, [pageHeight, heights, id, settings.mode]);

  // A page as wide as the window is another height in another window: what was measured no longer holds.
  useEffect(() => {
    const forget = () => setHeights((known) => (known.size === 0 ? known : new Map()));
    window.addEventListener("resize", forget);
    return () => window.removeEventListener("resize", forget);
  }, []);
  useEffect(() => { setHeights((known) => (known.size === 0 ? known : new Map())); }, [settings.fit, settings.mode]);

  /**
   * Going on to another chapter keeps this screen, so it has to say what changed: the new chapter is announced,
   * and focus goes to its pages unless it is still on something that is there, such as the button just pressed.
   */
  const [announced, setAnnounced] = useState<string | null>(null);
  const announcedFor = useRef(id);
  useEffect(() => {
    if (announcedFor.current === id) return;
    announcedFor.current = id;
    setAnnounced(id);
    const focused = document.activeElement;
    if (focused === null || focused === document.body || focused.closest("[inert]") !== null) {
      stage.current?.focus({ preventScroll: true });
    }
  }, [id]);

  // Interaction reveals the controls in Smart; in Minimal it does not, which is the whole point.
  const show = useCallback((event: React.MouseEvent) => {
    if (atEdge(event.clientY) && settings.controls !== "minimal") setControlsVisible(true);
  }, [settings.controls]);

  const summon = useCallback(() => {
    setSummoned(true);
    setControlsVisible(true);
    setHint(false);
  }, []);

  /** Go to one page: the same bookkeeping however the reader got there (keys, taps, scrubber, Home/End). */
  const goTo = useCallback((slot: number) => {
    if (pages.length === 0) return;
    const clamped = Math.min(pages.length - 1, Math.max(0, slot));
    moved.current = true;
    if (settings.mode !== "long_strip" && clamped !== indexRef.current) {
      const nextPages = new Set(visiblePages(pages, clamped, settings).map((page) => page.index));
      setLoaded((current) => new Set([...current].filter((page) => nextPages.has(page))));
    }
    // In Long Strip the page is somewhere down the strip: going to it means scrolling there.
    if (settings.mode === "long_strip" && clamped !== indexRef.current) setScrollTo(clamped);
    indexRef.current = clamped;
    setIndex(clamped);
    setAtEnd(false);
    const fraction = (clamped + 1) / pages.length;
    record(fraction, { page: clamped + 1 });
    engage(fraction);
  }, [pages, settings, record, engage]);

  const step = useCallback((delta: number) => {
    // Back from the end of the chapter is back to its last page.
    if (delta < 0 && atEnd && settings.mode !== "long_strip") { setAtEnd(false); return; }
    const stride = settings.mode === "double"
      ? Math.max(1, visiblePages(pages, indexRef.current, settings).length) : 1;
    const target = indexRef.current + delta * stride;
    if (pages.length > 0 && target >= pages.length) {
      setAtEnd(true);
      if (settings.mode === "long_strip") {
        interacted.current = true;
        stage.current?.querySelector(".reader__end")?.scrollIntoView?.({ block: "center", behavior: "instant" });
      }
      return;
    }
    goTo(Math.max(0, target));
  }, [pages, settings, goTo, atEnd]);

  const toggleBars = useCallback(() => {
    if (controlsVisible) {
      setControlsVisible(false);
      setSummoned(false);
    } else {
      summon();
    }
  }, [controlsVisible, summon]);

  /**
   * The page's thirds are its buttons, for a finger and a mouse alike: the outer thirds turn the page the way the
   * book reads, the middle shows or hides the bars (§26.5). Each answers at once. So a second tap on a side is
   * one more page, and only in the middle, where two taps undo each other, does a double tap zoom.
   */
  const onStageClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (zoom > 1 || onControl(event.target)) return;
    if (!controlsVisible && atEdge(event.clientY) && Date.now() - barsWent.current < LATE_MS) { summon(); return; }
    const side = settings.mode === "long_strip" ? "middle" : thirdOf(event);
    if (side === "middle") { toggleBars(); return; }
    step((along === "rtl" ? side === "left" : side === "right") ? 1 : -1);
  }, [zoom, settings.mode, along, step, toggleBars, controlsVisible, summon]);

  // The thirds are invisible, so a finger is told about them once, the first time there is a page to turn with them.
  const readable = loaded.size > 0 && failed.size === 0;
  useEffect(() => {
    if (!readable || settings.mode === "long_strip" || !coarsePointer() || hintSeen(ZONES_HINT_KEY)) return;
    setZonesHint(true);
    rememberHint(ZONES_HINT_KEY);
    return () => setZonesHint(false);
  }, [settings.mode, readable]);
  // It stays until it has been read: the next touch, wherever it lands, or key takes it away and does what it always does.
  useEffect(() => {
    if (!zonesHint) return;
    const gone = () => setZonesHint(false);
    window.addEventListener("pointerdown", gone);
    window.addEventListener("keydown", gone);
    return () => { window.removeEventListener("pointerdown", gone); window.removeEventListener("keydown", gone); };
  }, [zonesHint]);

  const changeZoom = useCallback((factor: number) => {
    setZoom((current) => {
      const next = clampZoom(current * factor);
      if (next === ZOOM_MIN) setPan({ x: 0, y: 0 });     // back to the fit means back to the middle
      return next;
    });
  }, []);

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (onControl(event.target)) return;
    if (zoom > 1) resetZoom();
    else if (settings.mode === "long_strip" || thirdOf(event) === "middle") changeZoom(ZOOM_STEP * 1.6);
  };

  /** Full screen is the reader's own (§26.5), bars and sheets and all: of a part of the page they would stay behind. */
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement !== null && document.fullscreenElement !== undefined) {
      void document.exitFullscreen?.();
      return;
    }
    void document.documentElement.requestFullscreen?.();
  }, []);
  useEffect(() => () => { if (document.fullscreenElement) void document.exitFullscreen?.(); }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  /*
   * One window listener for the reader's whole life, calling whatever handler the latest render made. A
   * listener re-subscribed in a passive effect can still hold the previous render's closure when a key
   * arrives right after the pages appear — and that closure has no pages, so the key would do nothing.
   */
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useLayoutEffect(() => {
    keyHandler.current = (event: KeyboardEvent) => {
      tabbing.current = event.key === "Tab" || (tabbing.current && ["Shift", "Enter", " "].includes(event.key));
      if (event.key === "Escape") { setPanel(null); return; }
      if (panel !== null || more !== null) return;
      // Tab is looking for a control: the bars come back so there is one to find (WCAG 2.4.7).
      if (event.key === "Tab") { if (settings.controls !== "minimal") setControlsVisible(true); return; }
      if (typingInto(event.target) || pressing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
      const forward = along === "rtl" ? "ArrowLeft" : "ArrowRight";
      const back = along === "rtl" ? "ArrowRight" : "ArrowLeft";
      // A page of a strip can be taller than the screen: these keys go down it, and the two arrows go from page to page.
      const down = { ArrowDown: LINE, ArrowUp: -LINE, PageDown: SCREENFUL, PageUp: -SCREENFUL, " ": event.shiftKey ? -SCREENFUL : SCREENFUL }[event.key];
      if (settings.mode === "long_strip" && down !== undefined) {
        interacted.current = true;
        stage.current?.scrollBy?.({ top: down * stage.current.clientHeight });
        event.preventDefault();
      }
      else if (event.key === forward || event.key === "ArrowDown" || event.key === "PageDown") { step(1); event.preventDefault(); }
      else if (event.key === back || event.key === "ArrowUp" || event.key === "PageUp") { step(-1); event.preventDefault(); }
      else if (event.key === " ") { step(event.shiftKey ? -1 : 1); event.preventDefault(); }
      else if (event.key === "Home") { goTo(0); event.preventDefault(); }
      else if (event.key === "End") { goTo(pages.length - 1); event.preventDefault(); }
      else if (event.key === "F") toggleFullscreen();
      else if (event.key === "t") setPanel("contents");
      else if (event.key === "s") setPanel("settings");
      else if (event.key === "f") toggleFullscreen();
      // §26.5: download belongs to the reader's own keyboard set, beside the contents and settings keys.
      else if (event.key === "d" && canDownload) fetchChapter();
      else if (event.key === "+" || event.key === "=") { changeZoom(ZOOM_STEP); event.preventDefault(); }
      else if (event.key === "-") { changeZoom(1 / ZOOM_STEP); event.preventDefault(); }
      else if (event.key === "0") { resetZoom(); event.preventDefault(); }
    };
  });

  /**
   * In Long Strip the reader's position is where they have scrolled to (§26.6, §26.11). It drives the
   * window, and it records progress through the same debounced, revision-carrying write as every other
   * mode, so nothing about §26.23 changes.
   */
  const onScroll = useCallback(() => {
    const node = stage.current;
    if (node === null || settings.mode !== "long_strip" || pages.length === 0) return;
    // The end is reached when what comes next can be read, and not before: the card lies there from the start.
    const card = node.querySelector(".reader__endNext, .reader__end a")?.getBoundingClientRect();
    if (card !== undefined && card.height > 0) setAtEnd(interacted.current && card.bottom <= node.getBoundingClientRect().bottom + 1);
    const slot = scrolledSlot(node, pages.length);
    if (slot === null || slot === indexRef.current) return;
    if (interacted.current) moved.current = true;
    indexRef.current = slot;
    setIndex(slot);
    record((slot + 1) / pages.length, { page: slot + 1 });
    if (interacted.current) engage((slot + 1) / pages.length);
  }, [settings.mode, pages.length, record, engage]);

  /** Ctrl and the wheel zooms; a plain wheel is scrolling, which Long Strip needs (§26.10). */
  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey) { interacted.current = true; return; }
    event.preventDefault();
    changeZoom(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
  }, [changeZoom]);

  const spread = (touches: React.TouchList): number | null => {
    if (touches.length < 2) return null;
    const [a, b] = [touches[0]!, touches[1]!];
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };

  const onTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    interacted.current = true;
    const first = event.touches[0];
    if (first === undefined) return;
    touch.current = { x: first.clientX, y: first.clientY, spread: spread(event.touches) };
  }, []);

  const onTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const start = touch.current;
    const first = event.touches[0];
    if (start === null || first === undefined) return;
    const pinch = spread(event.touches);
    if (pinch !== null && start.spread !== null && start.spread > 0) {
      setZoom((current) => clampZoom(current * (pinch / start.spread!)));
      touch.current = { ...start, spread: pinch };
      return;
    }
    if (zoom > 1) {      // while zoomed a drag pans, and never turns the page (§26.10)
      setPan((current) => ({ x: current.x + (first.clientX - start.x), y: current.y + (first.clientY - start.y) }));
      touch.current = { ...start, x: first.clientX, y: first.clientY };
    }
  }, [zoom]);

  const onTouchEnd = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const start = touch.current;
    touch.current = null;
    const last = event.changedTouches[0];
    if (start === null || last === undefined || zoom > 1 || settings.mode === "long_strip") return;
    const travelled = last.clientX - start.x;
    if (Math.abs(travelled) < SWIPE_MIN) return;          // a tap: the stage's thirds decide what it means
    const forward = along === "rtl" ? travelled > 0 : travelled < 0;
    step(forward ? 1 : -1);
  }, [zoom, settings.mode, along, step]);

  const say = (asked: Promise<unknown>, done: string) => {
    void asked.then(() => { toast.success(done); onRefreshWork?.(); }, (error: unknown) => { toast.error(errorText(error)); });
  };
  const fetchChapter = (repair = false) => {
    if (unit?.downloaded && !repair) { toast.success(t("work.downloaded")); return; }
    say(api.post("/api/downloads", repair ? { unit_ids: [id], repair } : { unit_ids: [id] }), t("read.downloading"));
  };

  /** With the mouse a zoomed page is moved as it is with a finger. */
  const onMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (zoom > 1 && event.buttons === 1) setPan((current) => ({ x: current.x + event.movementX, y: current.y + event.movementY }));
  };

  /** §26.16: manual, same-language, and never a claim that the pages line up. */
  const openElsewhere = useCallback((alternative: Alternative, position: "start" | "approximate") => {
    if (alternative.unit_id === null) return;
    flush();
    const fraction = position === "approximate" ? `&approx=${stored?.fraction ?? 0}` : "";
    setPanel(null);
    navigate(`${readerLink(alternative.unit_id, work, alternative.track_id)}${fraction}`);
  }, [flush, navigate, stored?.fraction, work]);

  const prevIndex = useRef(index);
  const prevUnit = useRef<string | null>(null);
  useEffect(() => {
    // Opening a chapter at its place is not turning a page: only a turn slides or fades.
    if (prevUnit.current !== id || opened === null) {
      prevUnit.current = opened === null ? null : id;
      prevIndex.current = index;
      return;
    }
    if (settings.mode === "long_strip" || settings.transition === "instant") {
      prevIndex.current = index;
      return;
    }
    const delta = index - prevIndex.current;
    prevIndex.current = index;
    if (delta === 0) return;
    const el = stage.current;
    if (!el) return;
    const cls = `reader__stage--${settings.transition}-${delta > 0 ? "forward" : "backward"}`;
    el.classList.remove("reader__stage--slide-forward", "reader__stage--slide-backward",
                         "reader__stage--fade-forward", "reader__stage--fade-backward");
    void el.offsetWidth;
    el.classList.add(cls);
    const cleanup = () => el.classList.remove(cls);
    el.addEventListener("animationend", cleanup, { once: true });
    const timer = setTimeout(cleanup, 300);
    return () => { clearTimeout(timer); el.removeEventListener("animationend", cleanup); };
  }, [id, opened, index, settings.mode, settings.transition]);

  // Reaching the end card is finishing the unit: the last page is recorded as read, the same write as any other.
  useEffect(() => {
    if (!atEnd || pages.length === 0) return;
    record(1, { page: pages.length });
  }, [atEnd, pages.length, record]);

  const preload = readerDefaults ?? PRELOAD;
  // Nothing of a chapter is laid out before it is known where it opens.
  const shownPages = opened === null ? NO_PAGES : pages;
  const window_ = stripWindow(shownPages.length, index, preload);
  const visible = settings.mode === "long_strip"
    ? shownPages.slice(window_.first, window_.last + 1)
    : visiblePages(shownPages, index, settings);
  const firstSlot = settings.mode === "long_strip" ? window_.first : index;
  const before = settings.mode === "long_strip" ? window_.first : 0;
  const after = settings.mode === "long_strip" ? shownPages.length - 1 - window_.last : 0;
  /** The room some pages take: what each was measured at, and the estimate for those not seen yet. */
  const room = (some: Page[]) => some.reduce((sum, page) => sum + (heights.get(page.index) ?? pageHeight), 0);

  // The pages of the chapter that is on screen, for when it is left: its place is where it will be opened again.
  const onScreen = useRef<{ id: string; pages: number[] }>({ id, pages: [] });

  useEffect(() => {
    const pool = new PagePreloads(id, () => rerenderPreloads((version) => version + 1));
    preloads.current = pool;
    return () => {
      for (const page of onScreen.current.id === id ? onScreen.current.pages : []) {
        const held = pool.take(page);
        if (held !== undefined) chapters.keepLeft(id, page, held);
      }
      pool.dispose();
      if (preloads.current === pool) preloads.current = null;
    };
  }, [id]);

  const nextSettled = next === null || chapters.settled(next.id);
  useEffect(() => {
    const pool = preloads.current;
    if (pool?.unitId !== id) return;
    const visibleIndexes = visible.map((page) => page.index);
    onScreen.current = { id, pages: settings.mode === "long_strip" ? [] : visibleIndexes };
    const foregroundPage = visible.find((page) =>
      !loaded.has(page.index) && !chapters.page(id, page.index) && !pool.page(page.index))?.index ?? null;
    if (settings.mode === "long_strip" || readyUnit !== id) {
      pool.update([], visibleIndexes, readyUnit === id ? foregroundPage : null);
      return;
    }
    // Everything asked for now stands in the same queue in front of the source, so the far pages wait their turn.
    const band = preloadBand(pages, index, visible.length, preload).slice(0, nextSettled ? undefined : NEAR_PAGES)
      .filter((page) => !chapters.page(id, page.index));
    pool.update(band.map((page) => page.index), visibleIndexes, foregroundPage);
  }, [id, pages, index, visible.length, settings.mode, readyUnit,
      preload.preload_next, preload.preload_previous, loaded, nextSettled]);

  // The server reads ahead of the page on screen, once that page is here: into the next chapter too, and in
  // Long Strip as well, where the browser itself only loads what is about to be scrolled to.
  const ahead = index + (settings.mode === "long_strip" ? 1 : visible.length) + 1;
  const askedAhead = useRef<{ id: string; page: number } | null>(null);
  useEffect(() => {
    if (readyUnit !== id || pages.length === 0) return;
    const last = askedAhead.current;
    if (last?.id === id && ahead >= last.page && ahead < last.page + READ_AHEAD_STEP) return;
    const timer = setTimeout(() => {
      askedAhead.current = { id, page: ahead };
      readAhead(id, { page: ahead, next_pages: NEXT_PAGES });
    }, 250);
    return () => clearTimeout(timer);
  }, [id, readyUnit, pages.length, ahead]);

  const currentPreloads = preloads.current?.unitId === id ? preloads.current : null;

  // The next unit's first page is got ready in this browser as soon as the page about to be turned to is here,
  // and a few more near the end. All of it goes as prefetches, which the server holds back under pressure.
  const nearEnd = pages.length > 0 && (atEnd || index >= pages.length - 2);
  const heldPage = (page: Page) => chapters.page(id, page.index) ?? currentPreloads?.page(page.index);
  const here = (page: Page) => loaded.has(page.index) || heldPage(page) !== undefined;
  const near = index + (settings.mode === "long_strip" ? 1 : visible.length) + NEAR_PAGES;
  /**
   * In Long Strip the browser asks for pages well off the screen, as urgently as for the one being read. Until the
   * next chapter's first page is here, those that cannot come into view before another page is the current one wait.
   */
  const waits = (slot: number) => settings.mode === "long_strip" && !nextSettled && Math.abs(slot - index) > NEAR_PAGES
    // A page that failed or was skipped is only a small box: the one under it may be in view.
    && room(shownPages.slice(Math.min(slot, index) + 1, Math.max(slot, index))
      .filter((page) => !failed.has(page.index) && !skipped.has(page.index))) >= window.innerHeight;
  const currentHere = shownPages[index] !== undefined && here(shownPages[index]);
  const nearHere = shownPages.length > 0 && shownPages.slice(index, near).every(here);
  const nextId = next?.id ?? null;
  useEffect(() => {
    // Never before the page on screen: whatever is asked for then only stands in its way.
    if (nextId === null || readyUnit !== id || !(currentHere || atEnd)) return;
    const warm = () => chapters.warm(nextId, nearEnd ? NEXT_PAGES : 1);
    if (nearHere || atEnd) { warm(); return; }
    const timer = setTimeout(warm, WARM_NEXT_MS);
    return () => clearTimeout(timer);
  }, [id, nextId, readyUnit, currentHere, nearHere, nearEnd, atEnd, index]);

  useEffect(() => { if (pageError !== null) onPagesFailed?.(); }, [pageError, onPagesFailed]);
  // The states in the contents are what the library knows now, not what it knew when the first chapter was opened.
  useEffect(() => {
    if (panel !== "contents") return;
    flush();
    onRefreshWork?.();
  }, [panel, flush, onRefreshWork]);

  /** The latest values for the page callbacks, which stay the same functions so the pages are not re-rendered. */
  const latest = useRef({ mode: settings.mode, pageHeight });
  useLayoutEffect(() => { latest.current = { mode: settings.mode, pageHeight }; });
  const onShown = useCallback((page: number, image: HTMLImageElement) => {
    setReadyUnit(id);
    const pool = preloads.current;
    if (pool?.unitId === id) pool.visibleLoaded(page);
    setLoaded((set) => (set.has(page) ? set : new Set(set).add(page)));
    const height = image.getBoundingClientRect().height;
    if (height <= 0 || latest.current.mode !== "long_strip") return;
    const container = stage.current;
    const anchor = container?.querySelector<HTMLElement>(`[data-page-slot="${indexRef.current}"]`);
    if (container && anchor && heightAnchor.current === null) {
      heightAnchor.current = { node: anchor,
        offset: anchor.getBoundingClientRect().top - container.getBoundingClientRect().top };
    }
    setHeights((known) => (known.get(page) === height ? known : new Map(known).set(page, height)));
    // One estimate for the pages not seen yet, updated only when it is materially wrong.
    if (Math.abs(height - latest.current.pageHeight) > 24) setPageHeight(height);
  }, [id]);
  const onBroken = useCallback((page: number) => {
    setFailed((set) => new Set(set).add(page));
    // A picture does not say why it failed: if OneShelf itself is away, the page waits for it.
    connection.failed();
  }, []);
  const tryAgain = useCallback((which: Iterable<number>) => {
    const again = [...which];
    if (again.length === 0) return;
    setPageRetries((retries) => new Map([...retries, ...again.map((page) => [page, (retries.get(page) ?? 0) + 1] as const)]));
    setFailed((set) => new Set([...set].filter((page) => !again.includes(page))));
  }, []);
  const reachable = useReachable();
  useOnReturn(() => tryAgain(failed));

  const broken = unit !== null && !unit.downloaded && unit.integrity !== "none";
  const place = Math.min(index + 1, pages.length);
  const entries: MenuEntry[] = [
    ...(narrow && canFill() ? [{ label: fullscreen ? t("reader.fullscreenExit") : t("reader.fullscreen"), icon: fullscreen ? "fullscreenExit" as const : "fullscreen" as const, onSelect: toggleFullscreen }] : []),
    { label: t("reader.zoomIn"), icon: "zoomIn", disabled: zoom >= ZOOM_MAX, onSelect: () => changeZoom(ZOOM_STEP) },
    { label: t("reader.zoomOut"), icon: "zoomOut", disabled: zoom <= ZOOM_MIN, onSelect: () => changeZoom(1 / ZOOM_STEP) },
    ...(zoom !== 1 ? [{ label: t("reader.zoomReset"), icon: "close" as const, onSelect: resetZoom }] : []),
    "rule",
    ...(unit?.read_state !== "read" ? [{ label: t("reader.markRead"), icon: "check" as const,
      onSelect: () => say(api.post(`/api/reader/units/${id}/mark-read`, {}), t("read.markedRead")) }] : []),
    ...(unit !== null && (unit.read_state !== "unread" || index > 0) ? [{ label: t("reader.markUnread"), icon: "eyeOff" as const,
      onSelect: () => say(api.post(`/api/reader/units/${id}/mark-unread`, {}), t("read.markedUnread")) }] : []),
    ...(unit?.downloaded ? [{ label: t("work.downloaded"), icon: "saved" as const, disabled: true }]
      : !canDownload || unit === null ? []
      : broken ? [{ label: t("reader.repair"), icon: "downloads" as const, note: t("read.broken"), onSelect: () => fetchChapter(true) }]
      : [{ label: t("read.download"), icon: "downloads" as const, onSelect: () => fetchChapter() }]),
    ...(canDownload && bulk.eligible.length > 1 ? [{ label: t("read.downloadAll"), icon: "downloads" as const, note: number(bulk.eligible.length),
      onSelect: () => { void bulk.queue(bulk.eligible); } }] : []),
    "rule",
    { label: t("reader.changeSource"), icon: "sources", note: source ?? undefined, onSelect: () => setPanel("source") },
  ];

  return (
    <div className={`reader reader--${settings.background}`} ref={root} onMouseMove={show} onPointerDown={() => { tabbing.current = false; }}
      data-resolved-theme={settings.background === "white" ? "light" : "dark"}>
      <TopBar title={title} chapter={unitName} back={workLink(work, track)} onLeave={leave} hidden={!controlsVisible}>
        <IconButton icon="contents" label={t("read.chapters")} onClick={() => setPanel("contents")} />
        {!narrow && canFill() && <IconButton icon={fullscreen ? "fullscreenExit" : "fullscreen"}
          label={fullscreen ? t("reader.fullscreenExit") : t("reader.fullscreen")} onClick={toggleFullscreen} />}
        {/* §26.2: content, reading controls, and everything else behind More. */}
        <IconButton icon="more" label={t("nav.more")} aria-haspopup="menu" aria-expanded={more !== null}
                    onClick={(event) => setMore(more === null ? event.currentTarget : null)} />
      </TopBar>
      {more !== null && <Menu title={unitName || title} entries={entries} anchor={more} onClose={() => setMore(null)} />}

      {/* The pages scroll, so the keyboard must be able to reach them (WCAG 2.1.1). */}
      <div className="reader__stage" data-testid="reader-stage" tabIndex={0} role="region" aria-label={t("reader.pages")}
           data-mode={settings.mode} data-end={atEnd} data-page-colors={settings.pageColors}
           data-night={settings.nightLight ? "on" : "off"}
           data-direction={settings.direction} data-fit={settings.fit} data-zoom={zoom}
           ref={stage} onPointerDown={(event) => { interacted.current = true; pointerKind.current = event.pointerType || "mouse"; }}
           onClick={onStageClick}
           onMouseMove={onMouseMove} onDragStart={(event) => event.preventDefault()}
           onWheel={onWheel} onScroll={onScroll} onDoubleClick={onDoubleClick}
           onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
           style={{ "--reader-zoom": zoom, "--reader-pan-x": `${pan.x}px`,
                    "--reader-pan-y": `${pan.y}px`,
                    ...(settings.mode === "long_strip" ? { gap: `${settings.gap}px` } : {}) } as React.CSSProperties}>
        {/* The stage is empty only until the pages arrive; say so instead of showing a blank page. */}
        {pageError === null && (heldPages === null || (pages.length > 0 && opened === null)) && <PageWaiting />}
        {pageError !== null && <div className="reader__say">
          <Failed message={pageError} retry={reloadPages} back={workLink(work, track)} onLeave={leave} />
        </div>}
        {heldPages !== null && pages.length === 0 && <div className="reader__say" role="alert">
          <Empty title={t("reader.emptyPages")}
                 action={<BackToWork primary to={workLink(work, track)} onLeave={leave} />} />
        </div>}
        {before > 0 && (
          <div className="reader__spacer" data-spacer="before" data-pages={before} aria-hidden="true"
               style={{ blockSize: `${room(shownPages.slice(0, window_.first))}px` }} />
        )}
        {visible.map((page, offset) => (
          skipped.has(page.index) ? (
            <div key={`${id}:${page.index}`} className="reader__skipped" aria-hidden="true" />
          ) : failed.has(page.index) ? (
            <div key={`${id}:${page.index}`} className="reader__failed" role="group" aria-label={t(reachable ? "reader.pageFailed" : "read.noConnection")}>
              <h2 className="reader__failedTitle">{t(reachable ? "reader.pageFailed" : "read.noConnection")}</h2>
              <p>{t(reachable ? "read.page.help" : "read.noConnection.page")}</p>
              {reachable && repairProblem !== null && <p className="reader__failedAgain" role="alert">{repairProblem}</p>}
              <div className="reader__failedActions">
                <Button variant="primary" onClick={() => tryAgain([page.index])}>{t("reader.retry")}</Button>
                {/* Repair is the same download again, through the normal validated commit (§16.5). */}
                {reachable && canDownload && <Button busy={repairing} disabled={unit?.integrity === "none"}
                        onClick={() => {
                          setRepairing(true);
                          setRepairProblem(null);
                          void api.post("/api/downloads", { unit_ids: [id], repair: true })
                            .then(() => toast.success(t("read.downloading")), () => setRepairProblem(t("reader.repairFailed")))
                            .finally(() => setRepairing(false));
                        }}>
                  {t("reader.repair")}
                </Button>}
                <Button variant="ghost" onClick={() => setSkipped((set) => new Set(set).add(page.index))}>{t("reader.skip")}</Button>
              </div>
            </div>
          ) : (
            <PageFrame key={`${id}:${page.index}`} index={page.index} label={page.label} slot={firstSlot + offset}
                       src={pageRetries.has(page.index)
                         ? `/api/reader/units/${id}/pages/${page.index}?retry=${pageRetries.get(page.index)}`
                         : heldPage(page)?.url ?? (currentPreloads?.pending(page.index) || waits(firstSlot + offset)
                           ? undefined : `/api/reader/units/${id}/pages/${page.index}`)}
                       held={pageRetries.has(page.index) ? undefined : heldPage(page)}
                       loaded={loaded.has(page.index)} strip={settings.mode === "long_strip"}
                       opening={firstSlot + offset === opened?.slot} height={heights.get(page.index) ?? pageHeight}
                       onShown={onShown} onBroken={onBroken} />
          )
        ))}
        {/* Single and Double keep the same bounded band in memory, without a second image request on page turn. */}
        {after > 0 && (
          <div className="reader__spacer" data-spacer="after" data-pages={after} aria-hidden="true"
               style={{ blockSize: `${room(shownPages.slice(window_.last + 1))}px` }} />
        )}
        {/* In a strip the end is simply what lies under the last page; one page at a time, it takes the page's place. */}
        {(settings.mode === "long_strip" ? shownPages.length > 0 && after === 0 : atEnd)
          && <EndOfUnit key={id} unit={unit} next={next} workId={work} trackId={track} onLeave={leave}
                        autoNext={settings.autoNext} reached={atEnd} />}
      </div>

      {/* How far into the chapter, on the ledge the page stands on: in sight when the bars are not. */}
      {pages.length > 0 && <div className="reader__ledge" aria-hidden="true" dir={along}
                                style={{ "--at": atEnd ? 1 : place / pages.length } as React.CSSProperties} />}
      <span className="visually-hidden" aria-live="polite">
        {announced === id && opened !== null ? t("reader.nowReading", { unit: unitName }) : ""}
      </span>
      <BottomBar hidden={!controlsVisible} direction={along} at={place} of={pages.length} label={t("reader.scrubber")}
                 place={t("read.place", { page: number(place), pages: number(pages.length) })} onGo={(page) => goTo(page - 1)}
                 // Numbers read left to right in every language, so "1 / 3" never turns into "3 / 1" in Arabic.
                 counter={pages.length > 0 && <bdi dir="ltr">{`${place} / ${pages.length}`}</bdi>}
                 previous={<ChapterStep unit={previous} kind="previous" workId={work} trackId={track} onLeave={flush} />}
                 next={<ChapterStep unit={next} kind="next" workId={work} trackId={track} onLeave={flush} />}>
        <IconButton icon="sliders" label={t("read.settings")} onClick={() => setPanel("settings")} />
      </BottomBar>

      {zonesHint && panel === null && (
        <div className="reader__zones" aria-hidden="true">
          <span className="reader__zone" />
          <span className="reader__zone reader__zone--middle"><span className="reader__hint">{t("read.zones")}</span></span>
          <span className="reader__zone" />
        </div>
      )}

      {/*
        * §26.3b: in Minimal the bars stay away until they are summoned, so the way back to them is a
        * real control — the centre zone the hint names, reachable by pointer and by keyboard alike.
        */}
      {settings.controls === "minimal" && !controlsVisible && panel === null && (
        <button type="button" className="reader__summon" onClick={summon} aria-label={t("reader.showControls")}>
          {hint && <span className="reader__hint">{t("read.summon")}</span>}
        </button>
      )}
      {approximate !== null && !moved.current && (
        <p className="reader__approximate" role="status">{t("reader.approximatePosition")}</p>
      )}

      {panel === "contents" && <ChaptersSheet units={units} currentId={id} workId={work} trackId={track} onClose={() => setPanel(null)} />}
      {panel === "settings" && (
        <SettingsPanel settings={settings} onChange={changeSettings} onClose={() => setPanel(null)} />
      )}
      {panel === "source" && (
        <SourceSwitch unitId={id} workId={work} tracks={details?.tracks ?? []} onClose={() => setPanel(null)}
                      onStart={(alternative) => openElsewhere(alternative, "start")}
                      onApproximate={(alternative) => openElsewhere(alternative, "approximate")} />
      )}
    </div>
  );
}

/** Whether the mouse or a finger is at the bars, and when one last was, or touched the screen anywhere. */
function useHand() {
  const at = useRef<number | null>(null);
  const last = useRef(0);
  const hand = useMemo(() => ({ near: () => at.current !== null && atEdge(at.current), lastAt: () => last.current }), []);
  useEffect(() => {
    const moves = (event: PointerEvent) => {
      if (hand.near()) last.current = Date.now();
      at.current = event.clientY;
    };
    const touches = (event: PointerEvent) => { at.current = event.clientY; last.current = Date.now(); };
    const lifts = (event: PointerEvent) => {
      last.current = Date.now();
      if (event.pointerType !== "mouse") at.current = null;
    };
    const leaves = () => { at.current = null; };
    window.addEventListener("pointermove", moves);
    window.addEventListener("pointerdown", touches);
    window.addEventListener("pointerup", lifts);
    window.addEventListener("pointercancel", lifts);
    document.documentElement.addEventListener("pointerleave", leaves);
    return () => {
      window.removeEventListener("pointermove", moves);
      window.removeEventListener("pointerdown", touches);
      window.removeEventListener("pointerup", lifts);
      window.removeEventListener("pointercancel", lifts);
      document.documentElement.removeEventListener("pointerleave", leaves);
    };
  }, [hand]);
  return hand;
}

/** A phone that cannot show a page over the whole screen is not offered it. */
const canFill = () => typeof document.documentElement.requestFullscreen === "function";

/**
 * Where the reader is, in Long Strip (§26.6).
 *
 * The mounted pages are asked where they are, because a chapter's pages are not all the same height and
 * an average would put the reader somewhere they are not — and, after a resume, could shift the window
 * away from the page they asked for. Only when there is no layout at all does this fall back to the
 * scroll fraction, which is the same approximation the spacers are built on.
 */
function scrolledSlot(stage: HTMLElement, count: number): number | null {
  const top = stage.getBoundingClientRect().top;
  for (const node of stage.querySelectorAll<HTMLElement>("[data-page-slot]")) {
    const rect = node.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > top + 1) return Number(node.dataset.pageSlot);
  }
  const travel = stage.scrollHeight - stage.clientHeight;
  if (travel <= 0) return null;
  const fraction = Math.min(1, Math.max(0, stage.scrollTop / travel));
  return Math.min(count - 1, Math.round(fraction * (count - 1)));
}

/**
 * The bounded window Long Strip keeps around the reader (§26.6, §26.18).
 *
 * Only these pages are mounted, so a three-hundred-page chapter is never held whole, and the band is
 * exactly the preload the Master asks for: the next seven and the previous four.
 */
function stripWindow(count: number, index: number, preload: ReaderDefaults): { first: number; last: number } {
  if (count === 0) return { first: 0, last: -1 };
  return {
    first: Math.max(0, index - preload.preload_previous),
    last: Math.min(count - 1, index + preload.preload_next),
  };
}

/** The pages fetched around what is on screen, never mounted into the reading flow (§26.18). */
function preloadBand(pages: Page[], index: number, onScreen: number, preload: ReaderDefaults): Page[] {
  const first = Math.max(0, index - preload.preload_previous);
  const last = Math.min(pages.length - 1, index + onScreen - 1 + preload.preload_next);
  return [...pages.slice(index + onScreen, last + 1), ...pages.slice(first, index).reverse()];
}

/**
 * Which pages are on screen (§26.7, §26.8).
 *
 * In Double Page the pairing starts after any leading single pages: the cover usually stands alone, and
 * Shift Pairing moves the whole pairing by one for a book with an extra single page in the middle.
 */
function visiblePages(pages: Page[], index: number, settings: ReaderSettings): Page[] {
  if (settings.mode === "long_strip") return pages;
  if (settings.mode !== "double") return pages.slice(index, index + 1);
  const singles = (settings.coverAlone ? 1 : 0) + (settings.shiftPairing ? 1 : 0);
  if (index < singles) return pages.slice(index, index + 1);
  return pages.slice(index, index + 2);
}
