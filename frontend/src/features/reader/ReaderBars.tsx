import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";

import type { Unit } from "@/api/types";
import { Icon } from "@/components/Icon";
import { useChapterName } from "@/features/work/chapterName";
import { useI18n } from "@/i18n/i18n";
import { chapterIntent } from "./chapterIntent";
import { readerLink } from "./links";

/** Above the page: the way back, what this is, and the few things one reaches for while reading. */
export function TopBar({ title, chapter, back, onLeave, hidden = false, children }: {
  title: string; chapter?: string | null; back: string; onLeave?: () => void; hidden?: boolean; children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    // Hidden bars are inert: the keyboard can never land on a control it cannot see (WCAG 2.4.7).
    <div role="toolbar" aria-label={t("reader.controls")} className="reader__bar reader__bar--top" data-hidden={hidden} inert={hidden}>
      <Link className="iconbutton" to={back} onClick={onLeave} aria-label={t("reader.back")} title={t("reader.back")}>
        <Icon name="back" />
      </Link>
      <div className="reader__heading">
        {/* In their own direction, so that what does not fit is the end and never the first words. */}
        <h1 className="reader__title" dir="auto" title={title}>{title}</h1>
        {chapter && <p className="reader__unit" dir="auto" title={chapter}>{chapter}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * Under the page: where you are, and the way on. It lies as the pages lie (`direction`), so that in a manga the next
 * chapter and the next page are both to the left, in any language.
 */
export function BottomBar({ hidden = false, ready = true, direction, previous, next, at, of, label, place, counter, onGo, children }: {
  hidden?: boolean;
  /** False while it is not known which way the book reads: its two ends would change places. */
  ready?: boolean;
  direction?: "ltr" | "rtl"; previous: ReactNode; next: ReactNode;
  /** The place, counted from 1. */
  at: number; of: number;
  /** What the slider moves through, and its place in words. */
  label: string; place: string; counter: ReactNode; onGo: (at: number) => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div role="toolbar" aria-label={t("reader.progressBar")} className="reader__bar reader__bar--bottom" data-hidden={hidden} inert={hidden}>
      <div className="reader__way" dir={direction} style={{ visibility: ready ? undefined : "hidden" }}>
        {previous}
        {of > 1 ? (
          <input type="range" className="reader__slider" aria-label={label} aria-valuetext={place} dir={direction}
                 min={1} max={of} value={at} aria-valuemin={1} aria-valuemax={of} aria-valuenow={at}
                 style={{ "--at": (at - 1) / (of - 1) } as CSSProperties}
                 onChange={(event) => onGo(Number(event.target.value))} />
        ) : <span className="reader__slider" />}
        <span className="reader__counter">{counter}</span>
        {next}
      </div>
      {children}
    </div>
  );
}

/** One step to either side; where there is none it stays in its place, so nothing jumps. `far`: to another chapter, not to the next page. */
export function Step({ kind, word, label, far = false, disabled = false, onPress, to, onLeave }: {
  kind: "previous" | "next"; word: string; far?: boolean; label: string; disabled?: boolean; onPress?: () => void; to?: string; onLeave?: () => void;
}) {
  const inside = <>
    {kind === "previous" && <Icon name={far ? "skipStart" : "chevronStart"} />}
    <span className="reader__stepWord" aria-hidden="true">{word}</span>
    {kind === "next" && <Icon name={far ? "skipEnd" : "chevronEnd"} />}
  </>;
  return to !== undefined
    ? <Link className="reader__step" to={to} {...chapterIntent} onClick={onLeave} aria-label={label} title={label}>{inside}</Link>
    : <button type="button" className="reader__step" disabled={disabled} onClick={onPress} aria-label={label} title={label}>{inside}</button>;
}

/** The chapter to either side, in the order of its source. */
export function ChapterStep({ unit, kind, workId, trackId, onLeave }: {
  unit: Unit | null; kind: "previous" | "next"; workId: string; trackId?: string | null; onLeave: () => void;
}) {
  const { t } = useI18n();
  const names = useChapterName();
  const plain = t(kind === "previous" ? "reader.previousChapter" : "reader.nextChapter");
  if (unit === null) return <Step kind={kind} far word={plain} label={plain} disabled />;
  return <Step kind={kind} far word={plain} to={readerLink(unit.id, workId, trackId)} onLeave={onLeave}
               label={t(kind === "previous" ? "reader.previousChapterNamed" : "reader.nextChapterNamed", { unit: names.full(unit) })} />;
}
