import { useCallback, useEffect, useMemo, useState } from "react";

import { ApiError, apiFetch } from "@/api/client";
import { useI18n } from "@/i18n/i18n";
import { directionFromText } from "@/lib/textDirection";
import { openEpub } from "./epub";
import type { Epub } from "./epub";
import { BookChrome, type BookInfo } from "./BookChrome";
import { BookFrame } from "./BookFrame";
import { BookSettings } from "./BookSettings";
import { CannotRead, PageWaiting } from "./ReaderWaiting";
import { PdfView } from "./PdfView";
import { readAhead } from "./readAhead";
import { openTextUnit } from "./textUnit";
import { BOOK_TYPE, loadSettings, saveSettings } from "./settings";
import type { ReaderSettings } from "./settings";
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

export function BookReader(props: BookInfo & { format: BookFormat }) {
  return <BookDocument key={`${props.unitId}:${props.format}`} {...props} />;
}

function BookDocument({ format, ...info }: BookInfo & { format: BookFormat }) {
  const { unitId, workId, trackId } = info;
  const { t, errorText } = useI18n();
  // The content owns the frame direction; the interface language only controls the surrounding UI.
  const [contentDirection, setContentDirection] = useState<"ltr" | "rtl" | null>(null);
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [book, setBook] = useState<Epub | null>(null);
  /** The chapter gone to by hand; until then it is the one this book was left on (§26.15). */
  const [chosen, setChosen] = useState<number | null>(null);
  const [chapter, setChapter] = useState<{ index: number; html: string; direction: "ltr" | "rtl"; text: string } | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings(workId || null, null));
  const { record, flush, stored, settled } = useProgress(unitId);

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

  // No chapter is shown before it is known which one: another document right after the first is a flash at best.
  const left = (stored?.locator as { chapter?: number } | null)?.chapter;
  const chapterIndex = book === null || (chosen === null && !settled) ? null
    : Math.min(Math.max(0, chosen ?? left ?? 0), book.spine.length - 1);

  useEffect(() => {
    if (book === null || chapterIndex === null) return;
    let live = true;
    void (async () => {
      try {
        const { html, text, direction } = await book.chapter(chapterIndex);
        if (!live) return;
        setChapter({ index: chapterIndex, html, text, direction: direction ?? book.direction ?? contentDirection
          ?? directionFromText(text) ?? "ltr" });
      } catch (error) {
        if (live) setFailure(error instanceof Error ? error.message : t("state.offline"));
      }
    })();
    return () => { live = false; };
  }, [book, chapterIndex, contentDirection, t]);

  // A place is only written over one that is known: without an answer from the library, opening a book writes nothing.
  const placeKnown = chosen !== null || stored !== null;
  useEffect(() => {
    if (book === null || chapter === null || !placeKnown) return;
    const read = book.spine.slice(0, chapter.index + 1).reduce((total, item) => total + item.characters, 0);
    record(book.characters === 0 ? 0 : read / book.characters, { chapter: chapter.index });
  }, [book, chapter, placeKnown, record]);

  const names = useMemo(() => book?.spine.map((item) => item.title) ?? [], [book]);
  const parts = useMemo(() => ({
    kind: "chapter" as const, count: names.length, nameOf: (at: number) => names[at - 1]!,
    textOf: async (at: number) => (await book!.chapter(at - 1)).text,
  }), [names, book]);

  if (failure !== null) {
    return <CannotRead title={info.title} unit={info.chapter} back={workLink(workId, trackId)} onLeave={flush} message={failure} retry={() => {
      setFailure(null);
      setBytes(null);
      setBook(null);
      setAttempt(current => current + 1);
    }} />;
  }
  if (format === "pdf") {
    return <PdfView book={info} data={bytes} onProgress={record} onLeave={flush}
                    storedPage={(stored?.locator as { page?: number } | null)?.page ?? null} />;
  }

  const look = BOOK_TYPE.theme[settings.bookTheme];
  // A chapter of a novel is named by the library; inside a book it is the book's own chapters that have names.
  const section = format === "text" || chapterIndex === null ? info.chapter : names[chapterIndex]!;
  return (
    <BookChrome book={info} parts={parts} at={chapterIndex === null || chapter === null ? null : chapterIndex + 1} section={section === info.title ? null : section}
                onGo={(at) => setChosen(at - 1)} onLeave={flush} text={chapter?.text ?? ""} noText={t("book.noText")}
                theme={look.scheme} colour={look.background} direction={chapter?.direction}
                settings={(close) => <BookSettings settings={settings} onChange={changeSettings} onClose={close} />}>
      {chapter === null ? <div className="book__frame"><PageWaiting /></div>
        : <BookFrame key={chapter.index} html={chapter.html} direction={chapter.direction} look={settings} title={t("book.content")} />}
    </BookChrome>
  );
}
