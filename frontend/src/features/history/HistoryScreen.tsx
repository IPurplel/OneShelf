import { useId, useState } from "react";
import { Link } from "react-router-dom";

import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Cover } from "@/components/Cover";
import { Empty } from "@/components/Empty";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { BackToMe } from "@/features/me/BackToMe";
import { useI18n } from "@/i18n/i18n";
import "./history.css";

type Entry = {
  updated_at: string; read_state: string; fraction: number | null; unit_title: string | null;
  work_id: string; work_title: string; cover_url: string | null;
};
type Day = { day: string; works: Entry[][] };

const FIRST = 200, MOST = 500;

/** The reader's own calendar day: stored times are UTC, and a day ends where the reader is. */
const dayOf = (moment: Date) => `${moment.getFullYear()}-${String(moment.getMonth() + 1).padStart(2, "0")}-${String(moment.getDate()).padStart(2, "0")}`;

/** Each day once, newest first, and in it each work once with the chapters read that day. */
function byDay(entries: readonly Entry[]): Day[] {
  const days = new Map<string, Map<string, Entry[]>>();
  for (const entry of entries) {
    const day = dayOf(new Date(entry.updated_at));
    const works = days.get(day) ?? new Map<string, Entry[]>();
    days.set(day, works.set(entry.work_id, [...(works.get(entry.work_id) ?? []), entry]));
  }
  return [...days].map(([day, works]) => ({ day, works: [...works.values()] }));
}

/** What you read and when, day by day. */
export function HistoryScreen() {
  const { t, date } = useI18n();
  const [limit, setLimit] = useState(FIRST);
  const { data, error, loading, reload } = useResource<{ entries: Entry[] }>("/api/history", { limit });
  const today = new Date();
  const name = (day: string) => {
    if (day === dayOf(today)) return t("history.today");
    if (day === dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return t("history.yesterday");
    const [year, month, number] = day.split("-").map(Number);
    return date(new Date(year!, month! - 1, number!), { weekday: "long", day: "numeric", month: "long", ...(year !== today.getFullYear() && { year: "numeric" }) });
  };
  return (
    <section className="screen screen--narrow">
      <BackToMe />
      <h1 className="screen__title">{t("history.title")}</h1>
      {data === null && error === null && <Skeleton shape="rows" />}
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data?.entries.length === 0 && (
        <Empty title={t("history.empty.title")} action={<LinkButton variant="primary" to="/shelf">{t("history.empty.action")}</LinkButton>}>{t("history.empty")}</Empty>
      )}
      {data && byDay(data.entries).map(({ day, works }) => (
        <section key={day} className="day" aria-labelledby={`day-${day}`}>
          <h2 id={`day-${day}`}>{name(day)}</h2>
          <ul className="day__works">{works.map((entries) => <Read key={entries[0]!.work_id} entries={entries} />)}</ul>
        </section>
      ))}
      {data && data.entries.length >= limit && limit < MOST && <Button busy={loading} onClick={() => setLimit(MOST)}>{t("history.older")}</Button>}
    </section>
  );
}

/** One work on one day: where you were last, and the other chapters behind a button. */
function Read({ entries }: { entries: Entry[] }) {
  const { t, tn, percent, date } = useI18n();
  const [open, setOpen] = useState(false);
  const list = useId();
  const [last, ...others] = entries as [Entry, ...Entry[]];
  const time = (entry: Entry) => <time dateTime={entry.updated_at}>{date(entry.updated_at, { timeStyle: "short" })}</time>;
  const unfinished = last.read_state !== "read" && last.fraction !== null;
  return (
    <li className="day__work">
      <Link className="day__link" to={`/works/${last.work_id}`}>
        <span className="day__cover"><Cover url={last.cover_url} title={last.work_title} width={48} /></span>
        <span className="day__words">
          <span className="day__title" dir="auto">{last.work_title}</span>
          {last.unit_title && last.unit_title !== last.work_title && <span className="day__unit" dir="auto">{last.unit_title}</span>}
          {unfinished && <span className="day__far"><Ledge read={last.fraction} />{t("history.readTo", { percent: percent(last.fraction!) })}</span>}
        </span>
        <span className="day__time">{time(last)}</span>
      </Link>
      {others.length > 0 && <>
        <button type="button" className="day__more" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}>
          {open ? t("history.fewer") : tn("history.more", others.length)}
        </button>
        <ul id={list} className="day__others" hidden={!open}>
          {others.map((entry) => <li key={entry.updated_at + entry.unit_title}><span><bdi>{entry.unit_title ?? entry.work_title}</bdi></span><span className="day__time">{time(entry)}</span></li>)}
        </ul>
      </>}
    </li>
  );
}
