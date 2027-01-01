import { Link } from "react-router-dom";

import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { BackToMe } from "@/features/me/BackToMe";
import { useI18n } from "@/i18n/i18n";
import { typeLabel } from "@/lib/contentType";
import { bytes, isolate } from "@/lib/format";
import "./stats.css";

type Stats = {
  library: { works: number; units: number; favorites: number; follows: number };
  reading: { unread: number; partial: number; read: number; completion_rate: number };
  downloads: { completed: number; total_bytes: number; total_pages: number };
  content_types: { type: string; count: number }[];
  activity: { day: string; count: number }[];
};

/** How far your shelf has been read, the last thirty days, and what stands on it. */
export function StatsScreen() {
  const { t, tn, number } = useI18n();
  const { data, error, reload } = useResource<Stats>("/api/stats");
  return (
    <section className="screen screen--narrow">
      <BackToMe />
      <h1 className="screen__title">{t("stats.title")}</h1>
      {data === null && error === null && <Skeleton count={6} />}
      {data === null && error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data !== null && data.library.works === 0 && (
        <Empty title={t("stats.empty.title")} action={<LinkButton variant="primary" to="/discover">{t("stats.empty.action")}</LinkButton>}>{t("stats.empty")}</Empty>
      )}
      {data !== null && data.library.works > 0 && <>
        <section className="paper stats__part" aria-labelledby="stats-read">
          <h2 id="stats-read">{tn("stats.readOf", data.library.units, { read: number(data.reading.read) })}</h2>
          <Ledge read={data.reading.read / Math.max(1, data.library.units)} />
          <p className="stats__note">{t("stats.rest", { started: number(data.reading.partial), unread: number(data.reading.unread) })}</p>
          {data.reading.read + data.reading.partial > 0 && <p className="stats__note">{t("stats.completionRate", { rate: number(data.reading.completion_rate, { style: "percent" }) })}</p>}
        </section>
        <Month activity={data.activity} />
        <section className="paper stats__part" aria-labelledby="stats-shelf">
          <div className="paper__head"><h2 id="stats-shelf">{t("stats.onShelf")}</h2><Link className="stats__link" to="/shelf">{t("stats.toShelf")}</Link></div>
          <Facts of={[["stats.works", number(data.library.works)], ["stats.favorites", number(data.library.favorites)], ["stats.follows", number(data.library.follows)]]} />
          <Kinds types={data.content_types} />
        </section>
        <section className="paper stats__part" aria-labelledby="stats-files">
          <h2 id="stats-files">{t("stats.downloads")}</h2>
          <p className="stats__note">{t("stats.downloadsShared")}</p>
          <Facts of={[["stats.filesDownloaded", number(data.downloads.completed)], ["stats.totalPages", number(data.downloads.total_pages)], ["stats.totalSize", isolate(bytes(data.downloads.total_bytes))]]} />
        </section>
      </>}
    </section>
  );
}

function Facts({ of }: { of: ["stats.works" | "stats.favorites" | "stats.follows" | "stats.filesDownloaded" | "stats.totalPages" | "stats.totalSize", string][] }) {
  const { t } = useI18n();
  return <dl className="stats__facts">{of.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}</dl>;
}

const DAYS = 30;

/** Thirty places on a ledge: the more was read on a day, the taller its book. The library counts days in UTC. */
function Month({ activity }: { activity: Stats["activity"] }) {
  const { t, tn, number, date } = useI18n();
  const counts = new Map(activity.map(({ day, count }) => [day, count]));
  const days = Array.from({ length: DAYS }, (_, index) => {
    const day = new Date(Date.now() - (DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10);
    return { day, count: counts.get(day) ?? 0 };
  });
  const total = days.reduce((sum, { count }) => sum + count, 0);
  const best = days.reduce((most, each) => (each.count > most.count ? each : most));
  const name = (day: string, options: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }) => date(`${day}T12:00:00Z`, { ...options, timeZone: "UTC" });
  return (
    <section className="paper stats__part" aria-labelledby="stats-month">
      <h2 id="stats-month">{t("stats.activity")}</h2>
      {total === 0 ? <p className="stats__note">{t("stats.activity.none")}</p> : <>
        <p className="stats__note">{tn("stats.activity.total", total)} {t("stats.activity.best", { day: name(best.day), count: number(best.count) })}</p>
        <div className="month" aria-hidden="true">
          {days.map(({ day, count }) => (
            <span key={day} className="month__day" title={`${name(day)}: ${number(count)}`}>
              {count > 0 && <span className="month__book" style={{ blockSize: `${Math.max(8, (count / best.count) * 100)}%` }} />}
            </span>
          ))}
        </div>
        <p className="month__ends" aria-hidden="true"><span>{name(days[0]!.day, { day: "numeric", month: "short" })}</span><span>{t("history.today")}</span></p>
        <ul className="visually-hidden">{days.filter(({ count }) => count > 0).map(({ day, count }) => <li key={day}>{name(day)}: {number(count)}</li>)}</ul>
      </>}
    </section>
  );
}

const KNOWN = ["manga", "manhwa", "manhua", "comic", "book", "novel", "paper", "other"];

/** What kinds of works there are, by the same words as everywhere else. */
function Kinds({ types }: { types: Stats["content_types"] }) {
  const { t, number } = useI18n();
  const most = Math.max(1, ...types.map(({ count }) => count));
  const word = (type: string) => (!type || type === "unknown" ? t("stats.type.unknown") : KNOWN.includes(type) ? typeLabel(type, t) : t("stats.type.other"));
  return (
    <dl className="kinds" aria-label={t("stats.contentTypes")}>
      {types.map(({ type, count }) => (
        <div key={type} className="kinds__row">
          <dt>{word(type)}</dt>
          <dd><span className="kinds__bar" style={{ inlineSize: `${(count / most) * 100}%` }} /><span>{number(count)}</span></dd>
        </div>
      ))}
    </dl>
  );
}
