import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import type { Unit } from "@/api/types";
import { SearchField } from "@/components/Field";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import { Toggle, Toggles } from "@/components/Toggle";
import { latinDigits, useChapterName } from "@/features/work/chapterName";
import { useI18n } from "@/i18n/i18n";
import { chapterIntent } from "./chapterIntent";
import { readerLink } from "./links";

type Filter = "all" | "unread" | "downloaded" | "new";
const KEEPS: Record<Filter, (unit: Unit) => boolean> = {
  all: () => true,
  unread: (unit) => unit.read_state !== "read",
  downloaded: (unit) => unit.downloaded,
  // What Follow recorded and has not been seen yet, never a guess (§26.12).
  new: (unit) => unit.is_new,
};
/** From here on a list is searched rather than scrolled. */
const LONG = 15;

/** The chapters without leaving the page: where you are in them, and any other one a press away. */
export function ChaptersSheet({ units, currentId, workId, trackId, onClose }: {
  units: readonly Unit[]; currentId: string; workId: string; trackId?: string | null; onClose: () => void;
}) {
  const { t, percent } = useI18n();
  const names = useChapterName();
  const [filter, setFilter] = useState<Filter>("all");
  const [words, setWords] = useState("");
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { list.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "center" }); }, []);
  const ordered = [...units].sort((a, b) => a.order - b.order);
  // A filter that would show everything or nothing is no help.
  const filters = (["unread", "downloaded", "new"] as const).filter((each) => filter === each || ordered.some(KEEPS[each]));
  const wanted = latinDigits(words.trim()).toLocaleLowerCase();
  const shown = ordered.filter((unit) => KEEPS[filter](unit)
    && (wanted === "" || unit.number?.startsWith(wanted) || unit.title?.toLocaleLowerCase().includes(wanted)));
  return (
    <Sheet title={t("read.chapters")} onClose={onClose}>
      {(ordered.length > LONG || filters.length > 0) && <div className="rlist__tools">
        {ordered.length > LONG && <SearchField label={t("work.find.field")} value={words} onChange={setWords} />}
        {filters.length > 0 && <Toggles label={t("read.filter")} line>
          {(["all", ...filters] as const).map((each) => <Toggle key={each} on={filter === each} onClick={() => setFilter(each)}>{t(`read.filter.${each}` as const)}</Toggle>)}
        </Toggles>}
      </div>}
      {shown.length === 0 && <p className="rlist__none" role="status">{t("read.filter.none")}</p>}
      <ul ref={list} className="rlist" {...chapterIntent}>
        {shown.map((unit) => {
          const { label, title } = names.parts(unit);
          return (
            <li key={unit.id}>
              <Link className="rlist__row" to={readerLink(unit.id, workId, trackId)} aria-current={unit.id === currentId ? "true" : undefined}
                    data-read={unit.read_state === "read"}>
                <span className="rlist__words"><bdi>{label}</bdi>{title !== null && <span className="rlist__more"><bdi>{title}</bdi></span>}</span>
                {unit.is_new && <span className="rlist__new">{t("work.chapter.new")}</span>}
                {unit.read_state === "partial" && <span className="rlist__note">{percent(unit.fraction)}</span>}
                {unit.downloaded && <span className="rlist__mark" title={t("work.downloaded")}><Icon name="saved" size={18} /><span className="visually-hidden">{t("work.downloaded")}</span></span>}
                {unit.read_state === "read" && <span className="rlist__mark" title={t("work.chapter.read")}><Icon name="check" size={18} /><span className="visually-hidden">{t("work.chapter.read")}</span></span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
