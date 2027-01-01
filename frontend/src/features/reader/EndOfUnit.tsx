import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import type { Unit } from "@/api/types";
import { Button, LinkButton } from "@/components/Button";
import { useChapterName } from "@/features/work/chapterName";
import { useI18n } from "@/i18n/i18n";
import { chapterIntent } from "./chapterIntent";
import { readerLink, workLink } from "./links";

/** How long the end of a chapter waits before going on by itself, when the reader turned that on. */
const AUTO_NEXT_SECONDS = 5;

/**
 * The end of a unit (§26.13): what comes next, by name and as the one thing to press, and the way back. In a strip it
 * lies under the last page from the start, so what happens by itself waits until it is `reached`.
 */
export function EndOfUnit({ unit, next, workId, trackId, onLeave, autoNext = false, reached = true }: {
  unit: Unit | null; next: Unit | null; workId: string; trackId?: string | null; onLeave: () => void;
  autoNext?: boolean; reached?: boolean;
}) {
  const { t, number } = useI18n();
  const names = useChapterName();
  const navigate = useNavigate();
  const nextLink = useRef<HTMLAnchorElement>(null);
  // It arrives as the result of reading on, so the next step is where the focus lands.
  useEffect(() => { if (reached) nextLink.current?.focus({ preventScroll: true }); }, [reached]);
  // Going on by itself is the reader's choice (the settings): a countdown they can stop, never a surprise.
  const [stays, setStays] = useState(false);
  const [left, setLeft] = useState(AUTO_NEXT_SECONDS);
  const counting = autoNext && next !== null && reached && !stays;
  useEffect(() => {
    if (!counting) { setLeft(AUTO_NEXT_SECONDS); return; }
    if (left === 0) { navigate(readerLink(next.id, workId, trackId)); return; }
    const tick = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(tick);
  }, [counting, left, next, navigate, workId, trackId]);
  const name = unit === null ? "" : names.full(unit);
  return (
    <section className="reader__end" aria-label={t("reader.end", { unit: name })}>
      <p className="reader__endNote">{t("read.end.finished")}</p>
      <h2 className="reader__endTitle"><bdi>{name}</bdi></h2>
      {next !== null ? (
        <Link ref={nextLink} className="reader__endNext" {...chapterIntent} to={readerLink(next.id, workId, trackId)}>
          <span>{t("read.end.next")}</span>
          <strong><bdi>{names.full(next)}</bdi></strong>
        </Link>
      ) : <p className="reader__endNote">{t("read.end.last")}</p>}
      {counting && left > 0 && (
        <p className="reader__endCount">
          {/* The seconds are for the eye: read out once, not five times. */}
          <span role="status" className="visually-hidden">{t("read.end.auto")}</span>
          <span aria-hidden="true">{t("read.end.autoIn", { seconds: number(left) })}</span>
          <Button onClick={() => setStays(true)}>{t("read.end.stay")}</Button>
        </p>
      )}
      <LinkButton variant={next === null ? "primary" : "ghost"} to={workLink(workId, trackId)} onClick={onLeave}>{t("reader.backToWork")}</LinkButton>
    </section>
  );
}
