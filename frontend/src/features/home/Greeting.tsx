import { useResource } from "@/api/useApi";
import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import { isolate } from "@/lib/format";

type Streak = { streak?: { current: number } };

const wordsAt = (hour: number): StringKey => (hour >= 5 && hour < 12 ? "home.morning" : hour >= 12 && hour < 17 ? "home.afternoon" : "home.evening");

/**
 * The name of the page is a greeting, with one quiet line beside it: how many days in a row were read. That line is an
 * encouragement; it is not there when there is nothing to say, or when it cannot be known.
 */
export function Greeting({ name, hidden }: { name: string; hidden: boolean }) {
  const { t, tn } = useI18n();
  // getTimezoneOffset() is UTC minus local, which is what the library counts the reader's own days with.
  const { data } = useResource<Streak>("/api/goals", { offset: new Date().getTimezoneOffset() }, { skip: hidden });
  const words = wordsAt(new Date().getHours());
  const days = data?.streak?.current ?? 0;
  return (
    <div className={hidden ? "visually-hidden" : "home__greeting"}>
      <h1 className="screen__title">{name ? t(`${words}Name` as StringKey, { name: isolate(name) }) : t(words)}</h1>
      {days > 0 && <p className="home__streak">{tn("home.streak", days)}</p>}
    </div>
  );
}
