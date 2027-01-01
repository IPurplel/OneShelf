import { useEffect, useState } from "react";

import { SearchField } from "@/components/Field";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";

type Hit = { at: number; before: string; found: string; after: string };
/** How much of the text around a find is shown with it. */
const BEFORE = 40, AFTER = 60;

function findIn(text: string, wanted: string, at: number): Hit | null {
  const start = text.toLowerCase().indexOf(wanted);
  if (start < 0) return null;
  const end = start + wanted.length;
  return { at, before: text.slice(Math.max(0, start - BEFORE), start), found: text.slice(start, end), after: text.slice(end, end + AFTER) };
}

/** Looks for words through a whole book or document, one part after the other, and shows each find as it is made. */
export function SearchSheet({ label, help, none, parts, textOf, nameOf, onGo, onClose }: {
  label: string; help?: string; none: string;
  /** How many chapters or pages there are, counted from 1. */
  parts: number; textOf: (at: number) => Promise<string>; nameOf: (at: number) => string;
  onGo: (at: number) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [words, setWords] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const wanted = words.trim().toLowerCase();
  const enough = wanted.length > 1;

  useEffect(() => {
    setHits([]);
    setSearching(enough);
    if (!enough) return;
    let live = true;
    void (async () => {
      for (let at = 1; at <= parts && live; at += 1) {
        const hit = findIn((await textOf(at)).replace(/\s+/g, " "), wanted, at);
        if (hit !== null && live) setHits((found) => [...found, hit]);
      }
      if (live) setSearching(false);
    })();
    return () => { live = false; };
  }, [wanted, enough, parts, textOf]);

  return (
    <Sheet title={label} onClose={onClose}>
      <div className="rlist__tools"><SearchField data-autofocus label={label} value={words} onChange={setWords} /></div>
      {help && !enough && <p className="choices__note">{help}</p>}
      <ul className="rlist">
        {hits.map((hit) => (
          <li key={hit.at}>
            <button type="button" className="rlist__row" onClick={() => onGo(hit.at)}>
              <span className="rlist__words">
                <bdi>{nameOf(hit.at)}</bdi>
                <span className="rlist__more" dir="auto">{hit.before}<mark>{hit.found}</mark>{hit.after}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {enough && (searching ? <p className="rlist__none">{t("read.searching")}</p>
        : hits.length === 0 && <p className="rlist__none">{none}</p>)}
    </Sheet>
  );
}
