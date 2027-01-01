import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { Unit } from "@/api/types";
import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { IconButton } from "@/components/Button";
import { Menu, type MenuEntry } from "@/components/Menu";
import { Sheet } from "@/components/Sheet";
import { TabPanel, Tabs } from "@/components/Tabs";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { HighlightPane, type Selected } from "./HighlightPane";
import { MarksList } from "./MarksList";
import { BottomBar, ChapterStep, Step, TopBar } from "./ReaderBars";
import { SearchSheet } from "./SearchSheet";
import { workLink } from "./links";
import type { useBookMarks, Locator } from "./useBookMarks";
import { MarkSaveNotice, useMarkSave } from "./useMarkSave";

/** What a book is, and what comes before and after it in its source. */
export type BookInfo = {
  unitId: string; workId: string; trackId?: string | null; title: string;
  /** The chapter or volume, when the work has more than this one. */
  chapter: string | null; previous: Unit | null; next: Unit | null;
};

/** What a book is divided in: a spine's chapters, or a document's pages. */
export type BookParts = {
  kind: "chapter" | "page"; count: number; nameOf: (at: number) => string; textOf: (at: number) => Promise<string>;
};

const WORDS = {
  chapter: { previous: "book.previous", next: "book.next", slider: "book.scrubber", search: "book.search", none: "book.noMatches", help: undefined },
  page: { previous: "pdf.previous", next: "pdf.next", slider: "reader.scrubber", search: "pdf.search", none: "pdf.noMatches", help: "pdf.searchHelp" },
} as const;

/**
 * Everything around a book or a document: its bars, where one is in it, what was marked in it, and how it looks.
 *
 * `at` counts the parts from 1, and is null until it is known where the book was left.
 */
export function BookChrome({ book, marks, parts, at, section, onGo, onMarked, onLeave, text, noText, theme, direction, colour, hidden = false, settings, actions, entries = [], children }: {
  book: BookInfo; marks: ReturnType<typeof useBookMarks>; parts: BookParts; at: number | null;
  /** Under the title: where in the book this is, by name. */
  section: string | null;
  /** To a part, and to a place in its words where that is known. */
  onGo: (at: number, start?: number) => void; onLeave: () => void;
  /** A quote of this part was kept or taken away, at this place in its words. */
  onMarked?: (start: number) => void;
  /** The words of this part, to highlight in; `noText` is said when it has none. */
  text: string; noText: string;
  theme: "light" | "dark"; direction?: "ltr" | "rtl"; colour?: string; hidden?: boolean;
  settings: (close: () => void) => ReactNode;
  /** More on the bar where there is room, and the same in the menu where there is none. */
  actions?: ReactNode; entries?: MenuEntry[]; children: ReactNode;
}) {
  const { t, errorText } = useI18n();
  const narrow = useMediaQuery(MOBILE_QUERY);
  const words = WORDS[parts.kind];
  const markSave = useMarkSave();
  const [panel, setPanel] = useState<null | "contents" | "search" | "highlight" | "settings">(null);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const close = () => setPanel(null);
  const go = (place: number, start?: number) => { onGo(place, start); close(); };
  const placeOf = (locator: Locator) => parts.kind === "chapter" ? (locator.chapter ?? 0) + 1 : locator.page ?? 1;
  const here: Locator = parts.kind === "chapter" ? { chapter: (at ?? 1) - 1 } : { page: at ?? 1 };

  const marked = marks.bookmarks.find((bookmark) => at !== null && placeOf(bookmark.locator) === at);
  const remove = (asked: Promise<void>) => {
    void asked.then(() => toast.success(t("read.mark.removed")), (error: unknown) => toast.error(errorText(error)));
  };
  const removeQuote = (id: string) => {
    const quote = marks.highlights.find((each) => each.id === id)!;
    remove(marks.removeHighlight(id).then(() => { if (placeOf(quote.locator) === at) onMarked?.(quote.locator.start ?? 0); }));
  };
  const keepQuote = ({ text: words, start, end }: Selected) => {
    close();
    void markSave.save((operationId) => marks.addHighlight({ ...here, start, end }, words, operationId).then((made) => {
      onMarked?.(start);
      toast.success(t("read.highlighted"), { label: t("work.undo"), onSelect: () =>
        remove(marks.removeHighlight(made.id).then(() => onMarked?.(start))) });
    }));
  };
  const keep = (action: (operationId: string) => Promise<void>, done: string) =>
    void markSave.save((operationId) => action(operationId).then(() => toast.success(done)));
  const toggleBookmark = () => {
    if (marked !== undefined) { remove(marks.removeBookmark(marked.id)); return; }
    keep((operationId) => marks.addBookmark(here, parts.nameOf(at!), operationId), t("read.bookmarked"));
  };

  // To the side the book reads to is on, in any language; up and down belong to the page itself.
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    onKey.current = (event) => {
      const side = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (side === undefined || at === null || panel !== null || more !== null || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest("input, [role=dialog]")) return;
      const turned = (direction ?? document.documentElement.dir) === "rtl" ? -1 : 1;
      const place = at + side * turned;
      if (place >= 1 && place <= parts.count) onGo(place);
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const step = (kind: "previous" | "next") => {
    const place = at === null ? null : at + (kind === "next" ? 1 : -1);
    const other = book[kind];
    if (place !== null && (place < 1 || place > parts.count) && other !== null) {
      return <ChapterStep unit={other} kind={kind} workId={book.workId} trackId={book.trackId} onLeave={onLeave} />;
    }
    return <Step kind={kind} word={t(kind === "next" ? "read.next" : "read.previous")} label={t(words[kind])}
                 disabled={place === null || place < 1 || place > parts.count} onPress={() => onGo(place!)} />;
  };
  const searchLabel = t(words.search);

  return (
    <div className="reader book" data-resolved-theme={theme} style={colour === undefined ? undefined : { "--book-page": colour } as CSSProperties}>
      <TopBar title={book.title} chapter={section} back={workLink(book.workId, book.trackId)} onLeave={onLeave} hidden={hidden}>
        <IconButton icon="contents" label={t(parts.kind === "chapter" ? "reader.contents" : "pdf.marks")} onClick={() => setPanel("contents")} />
        {!narrow && <>
          <IconButton icon="search" label={searchLabel} disabled={parts.count === 0} onClick={() => setPanel("search")} />
          {actions}
        </>}
        <IconButton icon="quote" label={t("book.highlight")} disabled={at === null} onClick={() => setPanel("highlight")} />
        <IconButton icon="following" label={t("book.bookmark")} aria-pressed={marked !== undefined} disabled={at === null} onClick={toggleBookmark} />
        {narrow && <IconButton icon="more" label={t("nav.more")} aria-haspopup="menu" aria-expanded={more !== null}
                               onClick={(event) => setMore(more === null ? event.currentTarget : null)} />}
      </TopBar>
      {more !== null && <Menu title={section ?? book.title} anchor={more} onClose={() => setMore(null)} entries={[
        { label: searchLabel, icon: "search", disabled: parts.count === 0, onSelect: () => setPanel("search") },
        ...entries,
      ]} />}

      <MarkSaveNotice {...markSave} />
      {children}

      <BottomBar hidden={hidden} ready={at !== null} direction={direction} at={at ?? 1} of={at === null ? 1 : parts.count} label={t(words.slider)} onGo={onGo}
                 place={at === null ? "" : parts.nameOf(at)}
                 counter={at !== null && <span role="status">{t("book.position", { index: at, total: parts.count })}</span>}
                 previous={step("previous")} next={step("next")}>
        <IconButton icon="sliders" label={t("read.settings")} onClick={() => setPanel("settings")} />
      </BottomBar>

      {panel === "contents" && <BookContents parts={parts} at={at} marks={marks} placeOf={placeOf} onGo={go} onRemove={remove} onRemoveQuote={removeQuote} onClose={close} />}
      {panel === "search" && <SearchSheet label={searchLabel} help={words.help && t(words.help)} none={t(words.none)} parts={parts.count}
                                          textOf={parts.textOf} nameOf={parts.nameOf} onGo={go} onClose={close} />}
      {panel === "highlight" && (text === ""
        ? <Sheet title={t("book.highlight")} onClose={close}><p>{noText}</p></Sheet>
        : <HighlightPane text={text} direction={direction} onClose={close} onKeep={keepQuote} />)}
      {panel === "settings" && settings(close)}
    </div>
  );
}

/** What is in the book and what was marked in it. */
function BookContents({ parts, at, marks, placeOf, onGo, onRemove, onRemoveQuote, onClose }: {
  parts: BookParts; at: number | null; marks: ReturnType<typeof useBookMarks>; placeOf: (locator: Locator) => number;
  onGo: (at: number, start?: number) => void; onRemove: (asked: Promise<void>) => void; onRemoveQuote: (id: string) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  // Pages have no names worth a list: the slider is the way through those.
  const tabs = [...(parts.kind === "chapter" ? ["toc"] as const : []), "bookmarks", "highlights"] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs[0]!);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { list.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "center" }); }, []);
  const go = (locator: Locator) => onGo(placeOf(locator), locator.start);
  return (
    <Sheet title={t(parts.kind === "chapter" ? "reader.contents" : "pdf.marks")} onClose={onClose}>
      <Tabs id="book-contents" label={t("reader.contents")} value={tab} onChange={setTab}
            tabs={tabs.map((id) => ({ id, label: t(`book.tab.${id}` as const) }))} />
      <TabPanel id="book-contents" value={tab}>
        {tab === "toc" && <ul ref={list} className="rlist">
          {Array.from({ length: parts.count }, (_, index) => (
            <li key={index}>
              <button type="button" className="rlist__row" aria-current={index + 1 === at ? "true" : undefined} onClick={() => onGo(index + 1)}>
                <span className="rlist__words"><bdi>{parts.nameOf(index + 1)}</bdi></span>
              </button>
            </li>
          ))}
        </ul>}
        {tab === "bookmarks" && <MarksList none={t("book.noBookmarks")} onGo={go} onRemove={(id) => onRemove(marks.removeBookmark(id))}
          marks={marks.bookmarks.map(({ id, locator, label }) => ({ id, locator, words: label ?? parts.nameOf(placeOf(locator)) }))} />}
        {tab === "highlights" && <MarksList none={t("book.noHighlights")} onGo={go} onRemove={onRemoveQuote}
          marks={marks.highlights.map(({ id, locator, text }) => ({ id, locator, words: text }))} />}
      </TabPanel>
    </Sheet>
  );
}
