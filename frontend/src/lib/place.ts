import type { Place } from "@/api/types";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "./format";

/** What is counted in chapters; an extra or a prologue is known by its title. */
const NUMBERED = new Set(["chapter", "other", "unknown"]);

/**
 * Where somebody is in a work, in words: "Chapter 12, page 8 of 20". `brief` leaves the page out where a chapter says
 * enough. Null when there is nothing exact to say, as for a book that has no pages: then how much was read is better.
 */
export function usePlaceLine(): (place: Place | null | undefined, options?: { brief?: boolean }) => string | null {
  const { t, number } = useI18n();
  // Numbers come as text, "12.5" or "12b"; only the first is a number in the person's own digits.
  const count = (value: string) =>
    value.trim() !== "" && Number.isFinite(Number(value)) ? number(Number(value), { useGrouping: false }) : isolate(value);
  return (place, { brief = false } = {}) => {
    if (!place) return null;
    const part = place.number && NUMBERED.has(place.unit_type) ? t("place.chapter", { number: count(place.number) })
      : place.unit_type === "one_shot" ? null
      : place.title ? isolate(place.title)
      : place.volume ? t("place.volume", { number: count(place.volume) }) : null;
    if (place.page === null || (brief && part !== null)) return part;
    const page = number(place.page);
    if (place.pages === null) return part === null ? t("place.page", { page }) : t("place.in.page", { part, page });
    const pages = number(place.pages);
    return part === null ? t("place.pageOf", { page, pages }) : t("place.in.pageOf", { part, page, pages });
  };
}
