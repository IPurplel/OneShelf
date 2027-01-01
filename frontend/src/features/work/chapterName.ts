import type { Unit } from "@/api/types";
import { useI18n } from "@/i18n/i18n";

/** "Chapter 12: ", "Ch. 12 -", "الفصل 12" or a bare "12." in front of a chapter's own title. */
const WORDS = /^\s*(?:chapter|chap|ch|episode|ep|الفصل|فصل|الحلقة|حلقة)\.?\s*#?\s*([\d٠-٩]+(?:[.,][\d٠-٩]+)?)(?![\d٠-٩])\s*[:.،,–—-]*\s*/i;
const BARE = /^\s*#?([\d٠-٩]+(?:[.,][\d٠-٩]+)?)(?:\s*$|\s*[:.–—-]\s+)/;

/** Arabic digits as the library writes numbers, so that what is typed and what is stored can be compared. */
export const latinDigits = (text: string) => text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(",", ".");

type Named = Pick<Unit, "title" | "number">;

/**
 * A chapter's number and its own title, each said once: many sources call chapter 7 "Chapter 7". Nothing is counted
 * here: the number is the one the source gave, and a Prologue has none (INV-24).
 */
export function chapterParts({ title, number }: Named): { number: string | null; title: string | null } {
  const own = title?.trim() || null;
  if (number === null || own === null) return { number, title: own };
  const lead = WORDS.exec(own) ?? BARE.exec(own);
  if (lead !== null && Number(latinDigits(lead[1]!)) === Number(number)) return { number, title: own.slice(lead[0].length).trim() || null };
  // "Side story 7.5" says its number itself.
  const says = latinDigits(own).match(/\d+(?:\.\d+)?/g)?.includes(number) ?? false;
  return { number: says ? null : number, title: own };
}

/** Chapters by the names people use for them: "Chapter 7", and its own title when it has one. */
export function useChapterName() {
  const { t, number: inDigits } = useI18n();
  const digits = (number: string) => {
    const value = Number(number);
    // Only a number that is written the plain way: "007" and "12a" stay as the source wrote them.
    return String(value) === number ? inDigits(value, { useGrouping: false, maximumFractionDigits: 6 }) : number;
  };
  const parts = (unit: Named) => {
    const { number, title } = chapterParts(unit);
    return { label: number === null ? title ?? t("chapter.unnamed") : t("chapter.numbered", { number: digits(number) }),
             title: number === null ? null : title };
  };
  return {
    parts,
    digits,
    /** In one piece, for the name of a button or a dialog. */
    full: (unit: Named) => {
      const { label, title } = parts(unit);
      return title === null ? label : t("chapter.titled", { chapter: label, title });
    },
  };
}
