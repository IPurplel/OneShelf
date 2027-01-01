import { type MouseEvent, memo, type ReactNode, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { useMediaQuery } from "@/app/useMediaQuery";
import { api } from "@/api/client";
import type { Unit } from "@/api/types";
import { Button, IconButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Icon } from "@/components/Icon";
import { MenuButton } from "@/components/Menu";
import { Toggle } from "@/components/Toggle";
import { toast } from "@/components/Toast";
import { chapterIntent } from "@/features/reader/chapterIntent";
import { readerLink } from "@/features/reader/links";
import type { Deleted } from "@/features/files/useFileDeletion";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { personal } from "@/lib/storage";
import { useChapterName } from "./chapterName";
import { FindChapter } from "./FindChapter";
import type { BulkDownload } from "./useBulkDownload";
import { usePlace } from "./usePlace";

/** Rows above the current chapter that are still shown when the list opens at it. */
const ABOVE = 1;
/** Fewer hidden rows than this are not worth a button. */
const WORTH_HIDING = 6;
/** Drawn at once; the rest follows without holding up the page. */
const FIRST_ROWS = 60;
/** A list shorter than this needs no jumping and no filter. */
const LONG = 15;

/** How a date reads in a list: "yesterday", "3 days ago", "25 Dec", and the year once the day alone could be another one. */
function useListDate(): (value: string) => string {
  const { language } = useI18n();
  return useMemo(() => {
    const near = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
    const day = new Intl.DateTimeFormat(language, { day: "numeric", month: "short", timeZone: "UTC" });
    const year = new Intl.DateTimeFormat(language, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return (value) => {
      const at = Date.parse(value);
      // Sources write dates in many ways; what cannot be read as one is shown as it came.
      if (Number.isNaN(at)) return value;
      const days = Math.floor((at - today) / 86_400_000);
      return days <= 0 && days > -7 ? near.format(days, "day") : (days > -300 && days <= 0 ? day : year).format(at);
    };
  }, [language]);
}

type RowWords = { label: string; title: string | null; line: string | null; date: string | null };

/** One chapter. Drawn again only when something about it changes: there can be a thousand of them. */
const Row = memo(function Row({ unit, to, words, fresh, current, state, chosen, onDownload, onChoose }: {
  unit: Unit; to: string; words: RowWords; fresh: boolean; current: boolean;
  state: "saved" | "waiting" | "loading" | "failed" | "fetchable" | "none";
  /** Whether it is ticked, while several are being chosen. */
  chosen: boolean | null;
  onDownload: (unit: Unit) => void; onChoose: (unit: Unit, event: MouseEvent) => void;
}) {
  const { t } = useI18n();
  const read = unit.read_state === "read";
  const name = <>
    <span className="chapter__name"><bdi>{words.label}</bdi>{fresh && <span className="chapter__new">{t("work.chapter.new")}</span>}{words.title !== null && <span className="chapter__title" dir="auto">{words.title}</span>}</span>
    {read && <span className="visually-hidden">{t("work.chapter.read")}</span>}
    {words.line !== null && <span className="chapter__line">{words.line}</span>}
  </>;
  const date = words.date !== null && <span className="chapter__date">{words.date}</span>;
  const mark = <span className="chapter__mark">{read && <Icon name="check" size={18} />}</span>;
  const full = words.title === null ? words.label : `${words.label} ${words.title}`;
  const className = `chapter${read ? " chapter--read" : ""}${current ? " chapter--current" : ""}`;
  if (chosen !== null) {
    return (
      <li className={className} data-unit={unit.id}>
        <label className="chapter__choose">
          <input type="checkbox" checked={chosen} onChange={() => {}} onClick={(event) => onChoose(unit, event)} />
          <span className="chapter__words">{name}</span>
        </label>
        {date}{mark}
        <span className="chapter__file">{state === "saved" && <Icon name="saved" size={18} />}</span>
      </li>
    );
  }
  return (
    <li className={className} data-unit={unit.id} aria-current={current || undefined}>
      <Link className="chapter__open" to={to} title={words.title ?? undefined}><span className="chapter__words">{name}</span></Link>
      {date}{mark}
      {state === "fetchable" || state === "failed"
        ? <IconButton icon={state === "failed" ? "attention" : "downloads"} size={19} className={`chapter__file${state === "failed" ? " chapter__file--failed" : ""}`}
                      label={t(state === "failed" ? "work.chapter.downloadAgain" : "work.chapter.download", { chapter: full })} onClick={() => onDownload(unit)} />
        : state === "none" ? <span className="chapter__file" />
        : <span className="chapter__file chapter__file--said" role="img" title={t(`work.chapter.${state}`)} aria-label={t(`work.chapter.${state}`)}>
            <Icon name={state === "saved" ? "saved" : state === "waiting" ? "clock" : "downloads"} size={18} />
          </span>}
    </li>
  );
});

/**
 * The chapters of a work, as an index and not a table: the source's own order and numbers (INV-24), opened at the one
 * being read, with what was read before kept quiet.
 */
export function ChapterList({ units, workId, trackId, currentId, followed, fetchable, bulk, choosing, onChoosing, onChanged }: {
  units: readonly Unit[]; workId: string; trackId: string | null; currentId: string | null; followed: boolean; fetchable: boolean;
  bulk: BulkDownload; choosing: boolean; onChoosing: (on: boolean) => void; onChanged: () => void;
}) {
  const { t, tn, number, percent } = useI18n();
  const names = useChapterName();
  const listDate = useListDate();
  const orderKey = `chapters.order.${workId}`;
  const [order, setOrder] = useState(() => personal.get(orderKey));
  // Who follows a series comes for what is new; who starts one begins at its beginning.
  const newestFirst = order === null ? followed : order === "newest";
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [whole, setWhole] = useState(false);
  const narrow = useMediaQuery("(max-width: 699px)");
  const [finding, setFinding] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const last = useRef<string | null>(null);

  const read = units.filter((unit) => unit.read_state === "read").length;
  const begun = units.some((unit) => unit.read_state !== "unread");
  const current = begun ? units.find((unit) => unit.id === currentId && unit.read_state !== "read") : undefined;
  const place = usePlace(current);
  // Opening the page is what makes them seen, so what was new then stays marked for as long as the page is looked at.
  const [found] = useState(() => new Set(units.filter((unit) => unit.is_new).map((unit) => unit.id)));
  const fresh = (unit: Unit) => unit.is_new || found.has(unit.id);

  const ordered = useMemo(() => {
    const kept = unreadOnly ? units.filter((unit) => unit.read_state !== "read") : units;
    return newestFirst ? [...kept].reverse() : kept;
  }, [units, unreadOnly, newestFirst]);
  const above = current === undefined ? 0 : ordered.findIndex((unit) => unit.id === current.id) - ABOVE;
  const hidden = whole || unreadOnly || above < WORTH_HIDING ? 0 : above;
  const shown = useMemo(() => ordered.slice(hidden), [ordered, hidden]);
  const hiddenNew = hidden === 0 ? 0 : ordered.slice(0, hidden).filter(fresh).length;
  const [drawn, setDrawn] = useState(FIRST_ROWS);
  useEffect(() => { if (shown.length > drawn) startTransition(() => setDrawn(Infinity)); }, [shown.length, drawn]);

  useEffect(() => { if (!choosing) { setChosen(new Set()); last.current = null; } }, [choosing]);
  useLayoutEffect(() => {
    if (revealed === null) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-unit="${revealed}"]`);
    if (row == null) return;
    setRevealed(null);
    row.scrollIntoView?.({ block: "nearest" });
    row.querySelector<HTMLElement>("a, input")?.focus({ preventScroll: true });
  }, [revealed, shown]);

  const reorder = () => {
    const next = newestFirst ? "oldest" : "newest";
    setOrder(next);
    personal.set(orderKey, next);
  };
  // The callbacks the rows hold stay the same, so that one change does not draw a thousand of them again.
  const latest = useRef({ bulk, shown });
  latest.current = { bulk, shown };
  const download = useCallback((unit: Unit) => void latest.current.bulk.queue([unit]), []);
  const choose = useCallback((unit: Unit, event: MouseEvent) => {
    const from = last.current, ids = latest.current.shown.map((each) => each.id);
    last.current = unit.id;
    const on = (event.target as HTMLInputElement).checked;
    // With Shift, everything between the last one and this one.
    const [start, end] = event.shiftKey && from !== null ? [ids.indexOf(from), ids.indexOf(unit.id)].sort((a, b) => a - b) : [];
    const meant = start === undefined || end === undefined || start < 0 ? [unit.id] : ids.slice(start, end + 1);
    setChosen((known) => {
      const next = new Set(known);
      for (const id of meant) if (on) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  const options = [
    ...(units.length >= LONG && read > 0 ? [{ word: t("work.chapters.unread"), on: unreadOnly, press: () => setUnreadOnly(!unreadOnly) }] : []),
    { word: t("work.chapters.newest"), on: newestFirst, press: reorder },
    { word: t("work.chapters.choose"), on: choosing, press: () => onChoosing(!choosing) },
  ];
  const line = (unit: Unit): string | null => {
    if (unit.id === current?.id) {
      if (unit.read_state === "unread") return t("work.chapter.next");
      if (place === undefined) return " ";                          // its line is there already, so nothing moves when it is known
      if (place !== null) return t("work.chapter.stopped", { page: number(place.page), pages: number(place.pages) });
    }
    return unit.read_state === "partial" ? t("work.chapter.stoppedAt", { percent: percent(unit.fraction) }) : null;
  };
  const stateOf = (unit: Unit) => unit.downloaded ? "saved" as const
    : unit.download_state === "downloading" ? "loading" as const
    : unit.download_state === "queued" || bulk.requested.has(unit.id) ? "waiting" as const
    : !fetchable || unit.availability === "unavailable" ? "none" as const
    : unit.download_state === "failed" ? "failed" as const : "fetchable" as const;

  return (
    <section className="chapters" aria-labelledby="chapters-title">
      <div className="chapters__head">
        <div className="chapters__name">
          <h2 id="chapters-title">{t("work.units")}</h2>
          <p className="chapters__count">{read === 0 ? tn("work.chapters.count", units.length)
            : t("card.and", { first: tn("work.chapters.count", units.length), second: tn("work.chapters.read", read) })}</p>
        </div>
        {units.length > 1 && (
          <div className="chapters__tools">
            {units.length >= LONG && <Button onClick={() => setFinding(true)}>{t("work.chapters.jump")}</Button>}
            {narrow ? (
              <MenuButton icon="more" label={t("work.chapters.options")} title={t("work.units")} entries={options.map(({ word, on, press }) => ({ label: word, note: t(on ? "work.on" : "work.off"), onSelect: press }))} />
            ) : options.map(({ word, on, press }) => <Toggle key={word} on={on} onClick={press}>{word}</Toggle>)}
          </div>
        )}
      </div>
      {shown.length === 0 ? <p className="chapters__none">{t("work.chapters.allRead")}</p> : (
        <div className="chapters__panel">
          {hidden > 0 && (
            <button type="button" className="chapters__hidden" onClick={() => { setWhole(true); setRevealed(ordered[0]!.id); }}>
              {tn(newestFirst ? "work.chapters.newer" : "work.chapters.earlier", hidden)}
              {hiddenNew > 0 && <span className="chapter__new">{tn("card.new", hiddenNew)}</span>}
            </button>
          )}
          <ul ref={list} className="chapters__list" aria-label={t("work.units")} {...chapterIntent}>
            {shown.slice(0, drawn).map((unit) => (
              <Entry key={unit.id} unit={unit} to={readerLink(unit.id, workId, trackId)} current={unit.id === current?.id} line={line(unit)}
                     date={unit.release_date} names={names} listDate={listDate} state={stateOf(unit)} fresh={fresh(unit)}
                     chosen={choosing ? chosen.has(unit.id) : null} onDownload={download} onChoose={choose} />
            ))}
          </ul>
        </div>
      )}
      {finding && <FindChapter units={units} currentId={currentId} to={(unit) => readerLink(unit.id, workId, trackId)} onClose={() => setFinding(false)} />}
      {choosing && <ChosenBar units={units.filter((unit) => chosen.has(unit.id))} bulk={bulk} fetchable={fetchable} onChanged={onChanged}
                              onAll={() => setChosen(chosen.size === ordered.length ? new Set() : new Set(ordered.map((unit) => unit.id)))}
                              all={chosen.size === ordered.length} onDone={() => onChoosing(false)} />}
    </section>
  );
}

/** Keeps the words of a row the same object while they say the same, so that `Row` can tell that nothing changed. */
function Entry({ unit, line, date, names, listDate, ...rest }: {
  unit: Unit; line: string | null; date: string | null; names: ReturnType<typeof useChapterName>; listDate: (value: string) => string;
} & Omit<Parameters<typeof Row>[0], "unit" | "words">): ReactNode {
  const { label, title } = names.parts(unit);
  const written = date === null ? null : listDate(date);
  const words = useMemo<RowWords>(() => ({ label, title, line, date: written }), [label, title, line, written]);
  return <Row unit={unit} words={words} {...rest} />;
}

/** What can be done with the chapters that were chosen. Stays in sight at the bottom while there are more to choose. */
function ChosenBar({ units, bulk, fetchable, all, onAll, onDone, onChanged }: {
  units: readonly Unit[]; bulk: BulkDownload; fetchable: boolean; all: boolean; onAll: () => void; onDone: () => void; onChanged: () => void;
}) {
  const { t, tn, errorText } = useI18n();
  const { account } = useAccounts();
  const narrow = useMediaQuery("(max-width: 899px), (max-height: 599px)");
  const [working, setWorking] = useState<"read" | "unread" | "delete" | null>(null);
  const [asking, setAsking] = useState(false);
  const saved = units.filter((unit) => unit.downloaded);
  const unread = units.filter((unit) => unit.read_state !== "read");
  const begun = units.filter((unit) => unit.read_state !== "unread");
  const ids = new Set(units.map((unit) => unit.id));
  const wanted = fetchable ? bulk.eligible.filter((unit) => ids.has(unit.id)) : [];

  /** One after the other: each is a small write in the library, and a thousand at once would only queue up there. */
  const each = async (kind: "read" | "unread" | "delete", chapters: readonly Unit[], call: (unit: Unit) => Promise<unknown>, done: () => string) => {
    setWorking(kind);
    try {
      for (const unit of chapters) await call(unit);
      toast.success(done());
      onDone();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setWorking(null);
      onChanged();
    }
  };
  const remove = () => {
    let files = 0, freed = 0;
    setAsking(false);
    void each("delete", saved, async (unit) => {
      const gone = await api.delete<Deleted>(`/api/units/${unit.id}/files`);
      files += gone.deleted_files;
      freed += gone.freed_bytes ?? 0;
    }, () => tn("files.deleted", files, { size: isolate(bytes(freed)) }));
  };
  const busy = working !== null;
  const everything = { word: t(all ? "work.chosen.clear" : "work.chosen.all"), press: onAll, off: false };
  const toUnread = { word: t("work.chosen.unread"), off: begun.length === 0 || busy,
    press: () => void each("unread", begun, (unit) => api.post(`/api/reader/units/${unit.id}/mark-unread`, {}), () => tn("work.chosen.markedUnread", begun.length)) };
  const toNothing = account.is_manager ? { word: t("work.finished.delete"), off: saved.length === 0 || busy, press: () => setAsking(true) } : null;
  return (
    <div className="chosen" role="region" aria-label={t("work.chapters.choose")}>
      <p className="chosen__count" role="status">{units.length === 0 ? t("work.chosen.none") : tn("work.chosen.count", units.length)}</p>
      {!narrow && <Button variant="ghost" onClick={everything.press}>{everything.word}</Button>}
      {narrow && <Button variant="ghost" onClick={onDone}>{t("work.done")}</Button>}
      {fetchable && <Button icon="downloads" busy={bulk.queueing} disabled={wanted.length === 0} onClick={() => { void bulk.queue(wanted).then(onDone); }}>{t("work.download")}</Button>}
      <Button busy={working === "read"} disabled={unread.length === 0 || busy}
              onClick={() => void each("read", unread, (unit) => api.post(`/api/reader/units/${unit.id}/mark-read`, {}), () => tn("work.chosen.markedRead", unread.length))}>
        {t("work.chosen.read")}
      </Button>
      {narrow ? (
        // Two lines at most in the hand, or there would be no chapters left to choose from.
        <MenuButton label={t("nav.more")} title={t("work.chapters.choose")} entries={[
          { label: everything.word, icon: "check", onSelect: everything.press },
          { label: toUnread.word, icon: "eyeOff", disabled: toUnread.off, onSelect: toUnread.press },
          ...(toNothing === null ? [] : [{ label: toNothing.word, icon: "trash" as const, danger: true, disabled: toNothing.off, onSelect: toNothing.press }]),
        ]} />
      ) : <>
        <Button busy={working === "unread"} disabled={toUnread.off} onClick={toUnread.press}>{toUnread.word}</Button>
        {toNothing !== null && <Button icon="trash" busy={working === "delete"} disabled={toNothing.off} onClick={toNothing.press}>{toNothing.word}</Button>}
        <Button variant="ghost" onClick={onDone}>{t("work.done")}</Button>
      </>}
      {asking && <ConfirmDialog danger title={tn("work.chosen.deleteTitle", saved.length)} body={t("work.chosen.deleteBody")} confirmLabel={t("files.delete.confirm")}
                                onCancel={() => setAsking(false)} onConfirm={remove} />}
    </div>
  );
}
