import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "@/components/Button";
import { useI18n } from "@/i18n/i18n";
import { BookChrome, type BookInfo } from "./BookChrome";
import { PdfSettings } from "./PdfSettings";
import { CannotRead, PageWaiting } from "./ReaderWaiting";
import { workLink } from "./links";
import type { useBookMarks } from "./useBookMarks";
import { loadSettings, saveSettings } from "./settings";
import type { ReaderSettings } from "./settings";

type TextItem = { str?: string; hasEOL?: boolean };
const ZOOM_STEP = 1.25;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 6;
const clampZoom = (zoom: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(zoom.toFixed(3))));
/** On a wide screen a page as wide as the screen would show a few lines at a time. */
const WIDEST = 1100;
/** More dots than this in one drawing and a phone gives up and shows nothing. */
const MOST_DOTS = 16_000_000;

/** Without layout (a fresh mount, or a test) a page still needs a scale; this is the readable default. */
const BASE_SCALE = 1.5;

type PdfPage = {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  render: (options: unknown) => { promise: Promise<void>; cancel: () => void };
  getTextContent: () => Promise<{ items: TextItem[] }>;
};
type PdfDocument = { numPages: number; getPage: (n: number) => Promise<PdfPage> };

/** The text a page carries, as the document itself wrote it — nothing is invented for a scan. */
async function pageText(document_: PdfDocument, page: number): Promise<string> {
  try {
    const content = await (await document_.getPage(page)).getTextContent();
    return content.items.map((item) => (item.str ?? "") + (item.hasEOL ? " " : "")).join("").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

/**
 * The PDF viewer (Master §26.22, §27, ledger K3).
 *
 * pdf.js renders into a canvas this component owns. Only the canvas layer is rendered — no annotation
 * layer, which is the only place pdf.js can run a document's own scripts — and the document is given no
 * network of its own. An untrusted PDF therefore has no script engine, no session and no privileged
 * application action available to it.
 *
 * Search reads the text layer the document carries; a scan without one is said to carry no text rather
 * than searched with invented content. Bookmarks and highlights are kept with the library (§26.22).
 */
export function PdfView({ book, marks, data, onProgress, onLeave, storedPage = null }: {
  book: BookInfo;
  marks: ReturnType<typeof useBookMarks>;
  data: ArrayBuffer | null;
  onProgress: (fraction: number, locator: unknown) => void;
  onLeave: () => void;
  /** The page the library says this document was left on (§26.15); null resumes nothing. */
  storedPage?: number | null;
}) {
  const { t, direction } = useI18n();
  const { unitId, workId } = book;
  const [document_, setDocument] = useState<PdfDocument | null>(null);
  const [page, setPage] = useState(1);
  const [text, setText] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Where the library has put this document; a newer place still moves it while nobody has turned a page. */
  const resumed = useRef<{ unitId: string; page: number } | null>(null);
  const at = useRef(page);
  at.current = page;
  const frame = useRef<HTMLDivElement | null>(null);
  const sheet = useRef<HTMLDivElement | null>(null);
  /** The page that is drawn: what was there stays in sight until the next one is ready. */
  const [drawn, setDrawn] = useState<number | null>(null);
  const [hidden, setHidden] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings(workId || null, null));
  const [room, setRoom] = useState({ width: 0, height: 0 });

  /**
   * The fit is measured against the space the viewer has, and that space is not known at first paint:
   * without watching for it, a page would keep the fallback scale on a container that sizes late (a
   * fresh mount, a window resize, a drawer opening beside it).
   */
  useEffect(() => {
    const node = frame.current;
    if (node === null) return;
    const measure = () => {
      const style = getComputedStyle(node);
      const width = node.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      const height = node.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
      setRoom((known) => known.width === width && known.height === height ? known : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [failure]);

  /** §26.17: how a document is scaled is remembered like every other reader setting. */
  const changeSettings = useCallback((update: Partial<ReaderSettings>) => {
    setSettings((current) => {
      const merged = { ...current, ...update };
      saveSettings(workId || null, merged);
      return merged;
    });
  }, [workId]);

  /**
   * The scale a page is drawn at (§26.22b).
   *
   * Fit width and fit page are measured against the space the viewer actually has; zoom multiplies
   * whatever the fit gives, so zooming never loses the fit it started from.
   */
  const scaleFor = useCallback((size: { width: number; height: number }) => {
    if (room.width <= 0) return BASE_SCALE * settings.pdfZoom;
    const byWidth = Math.min(room.width, WIDEST) / size.width;
    return (settings.pdfFit === "page" ? Math.min(room.width / size.width, room.height / size.height) : byWidth) * settings.pdfZoom;
  }, [settings.pdfFit, settings.pdfZoom, room]);

  const zoom = useCallback((factor: number) => changeSettings({ pdfZoom: clampZoom(settings.pdfZoom * factor) }), [changeSettings, settings.pdfZoom]);

  useEffect(() => {
    if (data === null) return;
    let live = true;
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
        // pdf.js 5 removed eval from its rendering path, and embedded PDF scripts only ever run in the
        // annotation layer, which this viewer never renders. Auto-fetch and ranged requests are off, so
        // the document cannot drive network activity of its own.
        const task = pdfjs.getDocument({
          data: new Uint8Array(data),
          disableAutoFetch: true,
          disableRange: true,
        });
        const loaded = await task.promise;
        if (live) setDocument(loaded as unknown as PdfDocument);
      } catch (error) {
        if (live) setFailure(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { live = false; };
  }, [data, attempt]);

  const shown = useRef<number | null>(null);
  useEffect(() => {
    if (document_ === null) return;
    let live = true;
    let drawing: { cancel: () => void } | null = null;
    void (async () => {
      try {
        const rendered = await document_.getPage(page);
        if (!live) return;
        const scale = scaleFor(rendered.getViewport({ scale: 1 }));
        const size = rendered.getViewport({ scale });
        // As sharp as the screen is, and never more than a phone can hold.
        const dots = Math.min(window.devicePixelRatio || 1, Math.sqrt(MOST_DOTS / (size.width * size.height)));
        const viewport = rendered.getViewport({ scale: scale * dots });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = `${size.width}px`;
        canvas.style.height = `${size.height}px`;
        const context = canvas.getContext("2d");
        if (context !== null) {
          const task = rendered.render({ canvasContext: context, viewport, canvas });
          drawing = task;
          await task.promise;
        }
        if (!live) return;
        place(frame.current!, sheet.current!, canvas, shown.current !== page);
        shown.current = page;
        setDrawn(page);
        setText(await pageText(document_, page));
        onProgress(page / document_.numPages, { page });
      } catch (error) {
        if (live) setFailure(error instanceof Error ? error.message : t("state.offline"));
      }
    })();
    // Of several pages turned in one go only the last is wanted.
    return () => { live = false; drawing?.cancel(); };
  }, [document_, page, onProgress, scaleFor, t]);

  useEffect(() => {
    if (document_ === null || storedPage === null) return;
    if (resumed.current?.unitId === unitId && resumed.current.page !== at.current) return;
    const to = Math.min(Math.max(1, storedPage), document_.numPages);
    resumed.current = { unitId, page: to };
    setPage(to);
  }, [document_, storedPage, unitId]);

  const count = document_?.numPages ?? 0;
  const parts = useMemo(() => ({
    kind: "page" as const, count, nameOf: (at: number) => t("pdf.page", { page: at }), textOf: (at: number) => pageText(document_!, at),
  }), [count, document_, t]);

  // Two fingers make the page larger or smaller: as it is while they move, and drawn anew once they let go.
  const pinched = useRef<(factor: number) => void>(() => undefined);
  useEffect(() => { pinched.current = zoom; }, [zoom]);
  useEffect(() => {
    const node = frame.current;
    if (node === null) return;
    let start: { apart: number; width: number; height: number } | null = null;
    let factor = 1;
    const apart = (event: TouchEvent) => Math.hypot(event.touches[0]!.clientX - event.touches[1]!.clientX, event.touches[0]!.clientY - event.touches[1]!.clientY);
    const begin = (event: TouchEvent) => {
      const canvas = sheet.current?.querySelector("canvas");
      if (event.touches.length !== 2 || !canvas) return;
      start = { apart: apart(event), width: canvas.clientWidth, height: canvas.clientHeight };
      factor = 1;
    };
    const change = (event: TouchEvent) => {
      const canvas = sheet.current?.querySelector("canvas");
      if (start === null || event.touches.length !== 2 || !canvas) return;
      event.preventDefault();
      factor = apart(event) / start.apart;
      canvas.style.width = `${start.width * factor}px`;
      canvas.style.height = `${start.height * factor}px`;
    };
    const finish = (event: TouchEvent) => {
      if (start === null || event.touches.length > 1) return;
      start = null;
      pinched.current(factor);
    };
    node.addEventListener("touchstart", begin, { passive: true });
    node.addEventListener("touchmove", change, { passive: false });
    node.addEventListener("touchend", finish);
    node.addEventListener("touchcancel", finish);
    return () => {
      node.removeEventListener("touchstart", begin);
      node.removeEventListener("touchmove", change);
      node.removeEventListener("touchend", finish);
      node.removeEventListener("touchcancel", finish);
    };
  }, [failure]);

  /** As in a chapter of pages: the sides turn the page, the middle shows or hides the bars. */
  const onPress = (event: React.MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const across = box.width === 0 ? 0.5 : (event.clientX - box.left) / box.width;
    const turn = settings.pdfZoom > 1 ? 0 : (across < 1 / 3 ? -1 : across > 2 / 3 ? 1 : 0) * (direction === "rtl" ? -1 : 1);
    if (turn === 0) { setHidden((current) => !current); return; }
    if (document_ !== null && page + turn >= 1 && page + turn <= count) setPage(page + turn);
  };

  if (failure !== null) {
    return <CannotRead title={book.title} unit={book.chapter} back={workLink(workId, book.trackId)} onLeave={onLeave} message={failure} retry={() => {
      setFailure(null);
      setDocument(null);
      setAttempt(current => current + 1);
    }} />;
  }

  const bigger = { label: t("reader.zoomIn"), disabled: settings.pdfZoom >= ZOOM_MAX, go: () => zoom(ZOOM_STEP) };
  const smaller = { label: t("reader.zoomOut"), disabled: settings.pdfZoom <= ZOOM_MIN, go: () => zoom(1 / ZOOM_STEP) };
  return (
    <BookChrome book={book} marks={marks} parts={parts} at={document_ === null ? null : page} section={book.chapter} onGo={setPage} onLeave={onLeave}
                text={text} noText={t("pdf.noText")} theme="dark" hidden={hidden}
                settings={(close) => <PdfSettings settings={settings} onChange={changeSettings} onClose={close} />}
                actions={<>
                  <IconButton icon="zoomOut" label={smaller.label} disabled={smaller.disabled} onClick={smaller.go} />
                  <IconButton icon="zoomIn" label={bigger.label} disabled={bigger.disabled} onClick={bigger.go} />
                </>}
                entries={[{ ...bigger, icon: "zoomIn", onSelect: bigger.go }, { ...smaller, icon: "zoomOut", onSelect: smaller.go }]}>
      {/* Zooming makes this pane scroll, so the keyboard must be able to reach it (WCAG 2.1.1). */}
      <div className="book__pdf" ref={frame} tabIndex={0} role="group" aria-label={t("pdf.pane")} dir="ltr" onClick={onPress}
           data-page-colors={settings.pageColors} data-night={settings.nightLight ? "on" : undefined}>
        {drawn === null && <PageWaiting />}
        <div ref={sheet} className="book__sheet" role="img" aria-label={t("book.content")} hidden={drawn === null} />
      </div>
    </BookChrome>
  );
}

/** Lays a page that is drawn on the pane: a new page from its top, the same one where it was being looked at. */
function place(pane: HTMLElement, sheet: HTMLElement, canvas: HTMLCanvasElement, fresh: boolean) {
  const was = { width: pane.scrollWidth, height: pane.scrollHeight, left: pane.scrollLeft + pane.clientWidth / 2, top: pane.scrollTop + pane.clientHeight / 2 };
  sheet.hidden = false;
  sheet.replaceChildren(canvas);
  pane.scrollLeft = (was.left / was.width) * pane.scrollWidth - pane.clientWidth / 2;
  pane.scrollTop = fresh ? 0 : (was.top / was.height) * pane.scrollHeight - pane.clientHeight / 2;
}
