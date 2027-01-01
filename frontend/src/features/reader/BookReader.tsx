import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError, apiFetch } from "@/api/client";
import { useI18n } from "@/i18n/i18n";
import { Sheet } from "@/components/Sheet";
import { directionFromText } from "@/lib/textDirection";
import { openEpub } from "./epub";
import type { Epub } from "./epub";
import { BookSettings } from "./BookSettings";
import { HighlightPane } from "./HighlightPane";
import { PdfView } from "./PdfView";
import { readAhead } from "./readAhead";
import { openTextUnit } from "./textUnit";
import { BOOK_TYPE, DEFAULT_SETTINGS, loadSettings, saveSettings } from "./settings";
import type { ReaderSettings } from "./settings";
import { useBookMarks } from "./useBookMarks";
import { MarkSaveNotice, useMarkSave } from "./useMarkSave";
import { workLink } from "./links";
import { useProgress } from "./useProgress";

/**
 * The Book Reader (Master §26.22) for EPUB and PDF.
 *
 * Untrusted document content never enters the application origin (§27, ledger K3): EPUB chapters are
 * sanitised and rendered inside a frame with an empty sandbox — no scripts, no same-origin — under its
 * own restrictive CSP, and PDFs are rendered by pdf.js with eval and PDF scripting disabled. Progress is
 * logical (chapter share for EPUB, page for PDF); there is no invented fixed page count.
 */
export type BookFormat = "epub" | "pdf" | "text";

export function BookReader(props: { unitId: string; format: BookFormat; workId: string; trackId?: string }) {
  return <BookDocument key={`${props.unitId}:${props.format}`} {...props} />;
}

function BookDocument({ unitId, format, workId, trackId }: { unitId: string; format: BookFormat; workId: string; trackId?: string }) {
  const { t, errorText } = useI18n();
  // The content owns the frame direction; the interface language only controls the surrounding UI.
  const [contentDirection, setContentDirection] = useState<"ltr" | "rtl" | null>(null);
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [book, setBook] = useState<Epub | null>(null);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [html, setHtml] = useState("");
  const [panel, setPanel] = useState<null | "contents" | "search" | "highlight" | "comfort">(null);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const [chapterText, setChapterText] = useState("");
  const marks = useBookMarks(unitId);
  const markSave = useMarkSave();
  const { record, flush, stored } = useProgress(unitId);
  const resumed = useRef<string | null>(null);

  useEffect(() => { setSettings(loadSettings(workId || null, null)); }, [workId]);

  const changeSettings = useCallback((update: Partial<ReaderSettings>) => {
    setSettings((current) => {
      const merged = { ...current, ...update };
      saveSettings(workId || null, merged);      // §26.17: a book remembers how it is read
      return merged;
    });
  }, [workId]);

  useEffect(() => {
    if (format !== "text") return;
    let live = true;
    void (async () => {
      try {
        // The server answers 404 rather than an empty unit, so an opened unit always has a section.
        const opened = await openTextUnit(unitId);
        if (!live) return;
        setContentDirection(opened.direction);
        setBook(opened);
        readAhead(unitId);                       // the next chapter of a novel, while this one is read
      } catch (error) {
        if (live) setFailure(errorText(error));
      }
    })();
    return () => { live = false; };
  }, [unitId, format, t, attempt]);

  useEffect(() => {
    if (format === "text") return;
    let live = true;
    void (async () => {
      try {
        const response = await apiFetch(`/api/reader/units/${unitId}/file?format=${format}`, { credentials: "same-origin" });
        if (!response.ok) {
          const payload = await response.json().catch(() => null);
          throw new ApiError(response.status, payload?.error?.code ?? "FILE_NOT_AVAILABLE",
                             payload?.error?.message ?? "This file is not on this device.");
        }
        const data = await response.arrayBuffer();
        if (live) setBytes(data);
      } catch (error) {
        if (live) setFailure(errorText(error));
      }
    })();
    return () => { live = false; };
  }, [unitId, format, t, attempt]);

  useEffect(() => {
    if (bytes === null || format !== "epub") return;
    let live = true;
    void (async () => {
      try {
        const opened = await openEpub(bytes);
        if (!live) opened.close();
        else if (opened.spine.length === 0) {
          opened.close();
          setFailure(t("book.noReadableChapters"));
        } else setBook(opened);
      } catch {
        if (live) setFailure(t("book.cannotOpen"));
      }
    })();
    return () => { live = false; };
  }, [bytes, format, t]);

  useEffect(() => () => book?.close(), [book]);

  useEffect(() => {
    if (book === null) return;
    let live = true;
    void (async () => {
      try {
        const chapter = await book.chapter(chapterIndex);
        if (!live) return;
        const direction = chapter.direction ?? book.direction ?? contentDirection
          ?? directionFromText(chapter.text) ?? "ltr";
        setHtml(frameDocument(chapter.html, direction, settings));
        setChapterText(chapter.text);
        const read = book.spine.slice(0, chapterIndex + 1).reduce((total, item) => total + item.characters, 0);
        record(book.characters === 0 ? 0 : read / book.characters, { chapter: chapterIndex });
      } catch (error) {
        if (live) setFailure(error instanceof Error ? error.message : t("state.offline"));
      }
    })();
    return () => { live = false; };
  }, [book, chapterIndex, contentDirection, record, settings, t]);

  /** Resume the chapter this book was left on (§26.15); reading the position writes nothing. */
  useEffect(() => {
    if (book === null || stored === null || resumed.current === unitId) return;
    resumed.current = unitId;
    const locator = stored.locator as { chapter?: number } | null;
    if (typeof locator?.chapter !== "number") return;
    setChapterIndex(Math.min(Math.max(0, locator.chapter), book.spine.length - 1));
  }, [book, stored, unitId]);

  const move = useCallback((delta: number) => {
    setChapterIndex((current) => {
      const target = current + delta;
      if (book === null || target < 0 || target >= book.spine.length) return current;
      return target;
    });
  }, [book]);

  if (failure !== null) {
    return (
      <div className="reader reader--white" data-resolved-theme="light">
        <div className="reader__failure">
          <p className="notice notice--problem" role="alert">{failure}</p>
          <div className="reader__failureActions">
            <button type="button" className="button" onClick={() => {
              setFailure(null);
              setBytes(null);
              setBook(null);
              setAttempt(current => current + 1);
            }}>{t("reader.retry")}</button>
            <Link className="button" to={workLink(workId, trackId)} onClick={flush}>{t("reader.backToWork")}</Link>
          </div>
        </div>
      </div>
    );
  }

  if (format === "pdf") {
    return <PdfView unitId={unitId} data={bytes} workId={workId} trackId={trackId} onProgress={record} onLeave={flush}
                    storedPage={(stored?.locator as { page?: number } | null)?.page ?? null} />;
  }

  return (
    <div className="reader reader--white book" data-resolved-theme="light">
      <div role="toolbar" aria-label={t("reader.controls")} className="reader__bar reader__bar--top">
        <Link className="reader__button" to={workLink(workId, trackId)} onClick={flush}>
          {t("reader.back")}
        </Link>
        <span className="reader__title" dir="auto">{book?.title ?? ""}</span>
        <button type="button" className="reader__button" onClick={() => setPanel("contents")}>
          {t("reader.contents")}
        </button>
        <button type="button" className="reader__button" onClick={() => setPanel("search")}>
          {t("book.search")}
        </button>
        <button type="button" className="reader__button"
                onClick={() => void markSave.save((operationId) => marks.addBookmark({ chapter: chapterIndex },
                                                               chapterLabel(book, chapterIndex), operationId))}>
          {t("book.bookmark")}
        </button>
        <button type="button" className="reader__button" onClick={() => setPanel("highlight")}>
          {t("book.highlight")}
        </button>
        <button type="button" className="reader__button" onClick={() => setPanel("comfort")}>
          {t("book.comfort")}
        </button>
      </div>

      <MarkSaveNotice {...markSave} />

      <iframe className="book__frame" title={t("book.content")} sandbox="" srcDoc={html} />

      <div role="toolbar" aria-label={t("reader.progressBar")} className="reader__bar reader__bar--bottom">
        <button type="button" className="reader__button" onClick={() => move(-1)}>{t("book.previous")}</button>
        <span role="status">
          {book === null ? t("state.loading")
            : t("book.position", { index: chapterIndex + 1, total: book.spine.length })}
        </span>
        <button type="button" className="reader__button" onClick={() => move(1)}>{t("book.next")}</button>
      </div>

      {panel === "contents" && (
        <BookContents book={book} current={chapterIndex} marks={marks}
                      onGo={(index) => { setChapterIndex(index); setPanel(null); }}
                      onClose={() => setPanel(null)} />
      )}
      {panel === "search" && (
        <BookSearch book={book} onGo={(index) => { setChapterIndex(index); setPanel(null); }}
                    onClose={() => setPanel(null)} />
      )}
      {panel === "comfort" && (
        <BookSettings settings={settings} onChange={changeSettings} onClose={() => setPanel(null)} />
      )}
      {panel === "highlight" && (
        <HighlightPane text={chapterText} onClose={() => setPanel(null)}
                       onKeep={(selection) => {
                         void markSave.save((operationId) => marks.addHighlight({ chapter: chapterIndex,
                           start: selection.start, end: selection.end }, selection.text, operationId));
                         setPanel(null);
                       }} />
      )}
    </div>
  );
}

function chapterLabel(book: Epub | null, index: number): string {
  return book?.spine[index]?.title ?? `Chapter ${index + 1}`;
}

/**
 * The document handed to the sandboxed frame. It carries its own CSP so that even if something survived
 * sanitisation it can neither execute nor fetch: only inline styles and the blob resources we made.
 */
function frameDocument(body: string, direction: "ltr" | "rtl", settings: ReaderSettings): string {
  const csp = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'; font-src blob:;";
  const size = BOOK_TYPE.size[settings.bookSize];
  const spacing = BOOK_TYPE.spacing[settings.bookSpacing];
  const theme = BOOK_TYPE.theme[settings.bookTheme];
  // Every one of these is OneShelf's own: the book supplies the words, never the stylesheet, and the
  // frame keeps the empty sandbox and the CSP it always had (§27, ledger K3).
  return `<!doctype html><html dir="${direction}"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>
      :root { color-scheme: ${settings.bookTheme === "dark" ? "dark" : "light"}; }
      body { margin: 0 auto; padding: ${BOOK_TYPE.margins[settings.bookMargins]}; max-width: 42rem;
             font-family: ${BOOK_TYPE.font[settings.bookFont]}; font-size: ${size}px; line-height: ${spacing};
             color: ${theme.ink}; background: ${theme.background}; }
      img { max-width: 100%; height: auto; }
      h1, h2, h3 { line-height: 1.3; }
    </style></head><body>${body}</body></html>`;
}

function BookContents({ book, current, marks, onGo, onClose }: {
  book: Epub | null;
  current: number;
  marks: ReturnType<typeof useBookMarks>;
  onGo: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"toc" | "bookmarks" | "highlights">("toc");

  return (
    <Sheet title={t("reader.contents")} onClose={onClose}>
      <div className="drawer__filters" role="tablist" aria-label={t("reader.contents")}>
        {(["toc", "bookmarks", "highlights"] as const).map((candidate) => (
          <button key={candidate} type="button" role="tab" className="chip" aria-selected={tab === candidate}
                  id={`book-contents-tab-${candidate}`} aria-controls="book-contents-panel"
                  onClick={() => setTab(candidate)}>
            {t(`book.tab.${candidate}` as const)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="book-contents-panel" aria-labelledby={`book-contents-tab-${tab}`} tabIndex={0}>
      {tab === "toc" && (
        <ul className="drawer__units">
          {(book?.spine ?? []).map((item, index) => (
            <li key={item.href}>
              <button type="button" className={index === current ? "drawer__unit is-current" : "drawer__unit"}
                      onClick={() => onGo(index)}>
                <span className="drawer__unitTitle" dir="auto">{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {tab === "bookmarks" && (
        <ul className="drawer__units">
          {marks.bookmarks.map((bookmark) => (
            <li key={bookmark.id}>
              <button type="button" className="drawer__unit" onClick={() => onGo(bookmark.locator.chapter ?? 0)}>
                <span className="drawer__unitTitle">{bookmark.label}</span>
              </button>
              <button type="button" className="chip" onClick={() => void marks.removeBookmark(bookmark.id)}>
                {t("book.removeMark")}
              </button>
            </li>
          ))}
          {marks.bookmarks.length === 0 && <li className="shelf__empty">{t("book.noBookmarks")}</li>}
        </ul>
      )}

      {tab === "highlights" && (
        <ul className="drawer__units">
          {marks.highlights.map((highlight) => (
            <li key={highlight.id}>
              <button type="button" className="drawer__unit" onClick={() => onGo(highlight.locator.chapter ?? 0)}>
                <span className="drawer__unitTitle">{highlight.text}</span>
              </button>
              <button type="button" className="chip" onClick={() => void marks.removeHighlight(highlight.id)}>
                {t("book.removeMark")}
              </button>
            </li>
          ))}
          {marks.highlights.length === 0 && <li className="shelf__empty">{t("book.noHighlights")}</li>}
        </ul>
      )}
      </div>
    </Sheet>
  );
}

function BookSearch({ book, onGo, onClose }: {
  book: Epub | null;
  onGo: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ index: number; label: string; excerpt: string }[]>([]);

  const spine = useMemo(() => book?.spine ?? [], [book]);

  useEffect(() => {
    if (book === null || query.trim().length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    void (async () => {
      const found: { index: number; label: string; excerpt: string }[] = [];
      for (let index = 0; index < spine.length; index += 1) {
        const chapter = await book.chapter(index);
        const position = chapter.text.toLowerCase().indexOf(query.trim().toLowerCase());
        if (position >= 0) {
          found.push({
            index,
            label: spine[index]!.title,
            excerpt: chapter.text.slice(Math.max(0, position - 40), position + 60),
          });
        }
      }
      if (live) setHits(found);
    })();
    return () => { live = false; };
  }, [book, query, spine]);

  return (
    <Sheet title={t("book.search")} onClose={onClose}>
      <input type="search" className="field" aria-label={t("book.search")} value={query}
             onChange={(event) => setQuery(event.target.value)} placeholder={t("book.search")} />
      <ul className="drawer__units">
        {hits.map((hit) => (
          <li key={hit.index}>
            <button type="button" className="drawer__unit" onClick={() => onGo(hit.index)}>
              <span className="drawer__unitTitle">{hit.label}</span>
              <span className="drawer__unitState">{hit.excerpt}</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
