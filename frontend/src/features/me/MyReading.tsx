import { useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { TextField } from "@/components/Field";
import { Icon } from "@/components/Icon";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { useI18n } from "@/i18n/i18n";
import "./me.css";

type Goals = {
  books: { year: number; goal: number | null; finished: number; expected_by_now: number | null; ahead: number | null };
  streak: { current: number; longest: number; read_today: boolean; last_7: boolean[] };
};

/** The reader's own day: getTimezoneOffset() is UTC minus local, which is what the library expects. */
const offset = () => new Date().getTimezoneOffset();
const MOST = 1000;

/**
 * The week, the days in a row and the year's books against a goal one sets. The words do the motivating: how far ahead
 * or behind the pace, and what one page today would make of it.
 */
export function MyReading() {
  const { t } = useI18n();
  const { data, error, reload } = useResource<Goals>("/api/goals", { offset: offset() });
  // Its room is kept from the start, so what stands below does not jump when it comes.
  if (data === null && error === null) return <div className="reading reading--waiting" aria-hidden="true" />;
  if (data === null) return <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>;
  return (
    <div className="reading">
      <Week streak={data.streak} />
      <Year books={data.books} onChanged={reload} />
    </div>
  );
}

/** Seven places on a ledge. A day with reading has its book. */
function Week({ streak }: { streak: Goals["streak"] }) {
  const { t, tn, date } = useI18n();
  const today = new Date();
  const day = (index: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - (streak.last_7.length - 1 - index));
  const nudge = streak.read_today ? t("goals.readToday")
    : streak.current > 0 ? t("goals.keepGoing", { next: streak.current + 1 }) : t("goals.startToday");
  return (
    <div className="reading__part">
      <ol className="week" aria-label={t("goals.week")}>
        {streak.last_7.map((read, index) => (
          <li key={index} className="week__day" data-read={read || undefined} data-today={index === streak.last_7.length - 1 || undefined}
              aria-label={t(read ? "me.day.read" : "me.day.missed", { day: date(day(index), { weekday: "long" }) })}>
            <span className="week__book" />
            <span className="week__name" aria-hidden="true">{date(day(index), { weekday: "narrow" })}</span>
          </li>
        ))}
      </ol>
      <p className="reading__figure"><Icon name="flame" size={22} />{tn("goals.streak", streak.current)}</p>
      <p className="reading__note">{nudge}</p>
      {streak.longest > streak.current && <p className="reading__note">{tn("goals.longest", streak.longest)}</p>}
    </div>
  );
}

function Year({ books, onChanged }: { books: Goals["books"]; onChanged: () => void }) {
  const { t, tn, errorText } = useI18n();
  const [value, setValue] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (wanted: string) => {
    const books_per_year = wanted.trim() === "" ? null : Number(wanted);
    if (books_per_year !== null && !(Number.isInteger(books_per_year) && books_per_year >= 1 && books_per_year <= MOST)) {
      setProblem(t("me.goal.invalid"));
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      await api.put(`/api/goals?offset=${offset()}`, { books_per_year });
      setValue(null);
      onChanged();
    } catch (error) {
      setProblem(errorText(error));
    }
    setBusy(false);
  };

  if (value !== null) {
    return (
      <form className="reading__part" noValidate onSubmit={(event) => { event.preventDefault(); if (!busy) void save(value); }}>
        <TextField label={t("me.goal.label", { year: books.year })} hint={t("me.goal.hint")} problem={problem} type="number" min={1} max={MOST}
                   inputMode="numeric" autoFocus value={value} onChange={setValue} />
        <div className="reading__actions">
          <Button type="submit" variant="primary" busy={busy}>{t("shelves.save")}</Button>
          <Button onClick={() => { setValue(null); setProblem(null); }}>{t("common.cancel")}</Button>
        </div>
      </form>
    );
  }
  const open = () => setValue(books.goal ? String(books.goal) : "12");
  if (!books.goal) {
    return (
      <div className="reading__part">
        <p className="reading__figure">{tn("goals.finishedNoGoal", books.finished, { year: books.year })}</p>
        <p className="reading__note">{t("goals.noGoal")}</p>
        <div className="reading__actions"><Button onClick={open}>{t("goals.set")}</Button></div>
      </div>
    );
  }
  // A goal set late in the year starts far "behind"; past a small gap, what is left becomes a plan instead.
  const left = Math.max(0, books.goal - books.finished);
  const now = new Date();
  const daysLeft = Math.ceil((new Date(now.getFullYear() + 1, 0, 1).getTime()
    - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  const pace = books.ahead === null ? null
    : books.ahead > 0 ? tn("goals.ahead", books.ahead)
    : books.ahead === 0 ? t("goals.onPace")
    : books.ahead >= -2 ? tn("goals.behind", -books.ahead)
    : tn("goals.plan", left, { every: Math.max(1, Math.floor(daysLeft / Math.max(1, left))) });
  return (
    <div className="reading__part">
      <p className="reading__figure">{t("goals.books", { finished: books.finished, goal: books.goal, year: books.year })}</p>
      <Ledge read={books.finished / books.goal} />
      {pace && <p className="reading__note">{pace}</p>}
      <div className="reading__actions"><Button onClick={open}>{t("goals.change")}</Button></div>
    </div>
  );
}
