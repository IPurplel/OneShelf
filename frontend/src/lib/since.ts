import { useI18n } from "@/i18n/i18n";

const day = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** When something came, as said at home: today, yesterday, 3 days ago; after two weeks the date itself. */
export function useSince(): (at: string) => string {
  const { language, date } = useI18n();
  const words = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  return (at) => {
    // Counted in days of the calendar, not in 24 hours; an hour more or less at a clock change is no day.
    const days = Math.round((day(new Date()) - day(new Date(at))) / 86_400_000);
    if (days > 14) return date(at);
    const said = words.format(-Math.max(0, days), "day");
    return said.charAt(0).toLocaleUpperCase(language) + said.slice(1);
  };
}
