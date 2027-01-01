import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import type { Unit } from "@/api/types";
import { SearchField } from "@/components/Field";
import { Sheet } from "@/components/Sheet";
import { chapterIntent } from "@/features/reader/chapterIntent";
import { useI18n } from "@/i18n/i18n";
import { chapterParts, latinDigits, useChapterName } from "./chapterName";

/** Every chapter by its number, so that any of them is one press away however long the series is. */
export function FindChapter({ units, currentId, to, onClose }: {
  units: readonly Unit[]; currentId: string | null; to: (unit: Unit) => string; onClose: () => void;
}) {
  const { t } = useI18n();
  const names = useChapterName();
  const navigate = useNavigate();
  const [words, setWords] = useState("");
  const grid = useRef<HTMLUListElement>(null);
  const wanted = latinDigits(words.trim()).toLocaleLowerCase();
  const exact = (unit: Unit) => unit.number !== null && wanted !== "" && Number(unit.number) === Number(wanted);
  const found = wanted === "" ? units : units.filter((unit) => unit.number?.startsWith(wanted) || unit.title?.toLocaleLowerCase().includes(wanted));
  // What was typed in full stands first: 14 before 140.
  const shown = wanted === "" ? found : [...found].sort((a, b) => Number(exact(b)) - Number(exact(a)));
  useLayoutEffect(() => { grid.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "center" }); }, []);
  const go = (event: FormEvent) => {
    event.preventDefault();
    if (wanted !== "" && shown[0] !== undefined) navigate(to(shown[0]));
  };
  return (
    <Sheet title={t("work.chapters.jump")} onClose={onClose}>
      <form role="search" className="find__field" onSubmit={go}>
        <SearchField label={t("work.find.field")} enterKeyHint="go" value={words} onChange={setWords} />
      </form>
      {shown.length === 0 && <p className="work__quiet" role="status">{t("work.find.none", { words: words.trim() })}</p>}
      <ul ref={grid} className="find" aria-label={t("work.units")} {...chapterIntent}>
        {shown.map((unit) => {
          const { number } = chapterParts(unit), full = names.full(unit);
          return (
            <li key={unit.id} className={number === null ? "find__cell find__cell--wide" : "find__cell"}>
              <Link className={unit.read_state === "read" ? "find__chapter find__chapter--read" : "find__chapter"} to={to(unit)} title={full}
                    aria-label={unit.read_state === "read" ? t("card.and", { first: full, second: t("work.chapter.read") }) : full}
                    aria-current={unit.id === currentId || undefined}>
                <bdi>{number === null ? full : names.digits(number)}</bdi>
              </Link>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
