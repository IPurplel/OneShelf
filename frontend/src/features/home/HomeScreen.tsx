import { lazy, Suspense, type ReactNode } from "react";

import { useAccounts } from "@/app/accounts";
import { useLive } from "@/app/live";
import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import type { FreshItem, HomeResponse, LibraryItem } from "@/api/types";
import { Button, LinkButton } from "@/components/Button";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { useCardLine, WorkCard } from "@/components/WorkCard";
import { WorkRowSkeleton } from "@/components/WorkGrid";
import { WorkLead, WorkRow } from "@/components/WorkRow";
import { chapterIntent } from "@/features/reader/chapterIntent";
import { readerLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";
import { usePlaceLine } from "@/lib/place";
import { useSince } from "@/lib/since";
import { Greeting } from "./Greeting";
import "./home.css";

// Only a library with nothing in it needs this.
const FirstWorks = lazy(() => import("./FirstWorks").then((m) => ({ default: m.FirstWorks })));

/**
 * Home (Master §31, §32.3–32.5): the book you are in and the others beside it, then the new chapters of what you
 * follow, then what was added. A shelf is there only with something on it, and nothing here asks a source or waits for
 * one: everything is the library's own.
 */
export function HomeScreen() {
  const { t } = useI18n();
  const { account } = useAccounts();
  const phone = useMediaQuery(MOBILE_QUERY);
  const { data, error, reload } = useResource<HomeResponse>("/api/home", { feeds: false });
  useLive(["shelf.changed", "follow.changed", "follow.releases"], reload);
  // A phone keeps this line for the book itself; the page still has its name for who cannot see it.
  const head = <Greeting name={account.name} hidden={phone} />;

  if (error !== null) {
    return (
      <section className="screen">
        {head}
        <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>
      </section>
    );
  }
  if (data === null) return <section className="screen">{head}<HomeSkeleton /></section>;

  const fresh = data.new_chapters ?? [];
  const reading = data.continue_reading;
  const pinned = data.hero?.reason === "pinned" ? data.hero : null;
  if (reading.length === 0 && pinned === null && fresh.length === 0 && data.recently_added.length === 0) {
    return (
      <section className="screen">
        {head}
        {/* Together, or the notice would be drawn first and pushed down. */}
        <Suspense fallback={null}><FirstWorks mayImport={account.is_manager} /><SetupNotice /></Suspense>
      </section>
    );
  }

  const [current, ...others] = reading;
  const beside = others.map((item) => <ReadingCard key={item.work_id} item={item} />);
  return (
    <section className="screen">
      {current === undefined && pinned === null && head}
      {current !== undefined ? <>
        <WorkRow title={t(phone ? "home.here" : "home.now")} head={head} lead={<Current item={current} />}>{!phone && beside}</WorkRow>
        {phone && others.length > 0 && <WorkRow title={t("home.now")} to="/shelf?view=reading">{beside}</WorkRow>}
      </> : pinned !== null && (
        <WorkRow title={t("home.pinned")} head={head}
                 lead={<WorkLead work={pinned} line={t("home.pinned")}>
                   <LinkButton variant="primary" large to={`/works/${pinned.work_id}`}>{t("work.open")}</LinkButton>
                 </WorkLead>} />
      )}
      {fresh.length > 0 && (
        <WorkRow title={t("home.fresh")} to="/shelf?view=new">
          {fresh.map((item) => <FreshCard key={item.work_id} item={item} onSeen={reload} />)}
        </WorkRow>
      )}
      {data.recently_added.length > 0 && (
        <WorkRow title={t("home.recent")} to="/shelf">
          {data.recently_added.map((item) => <WorkCard key={item.work_id} work={item} />)}
        </WorkRow>
      )}
      <SetupNotice />
    </section>
  );
}

/** The book you are in: where in it, and a button that opens that very page. */
function Current({ item }: { item: LibraryItem }) {
  const { t } = useI18n();
  const cardLine = useCardLine(), placeLine = usePlaceLine();
  const { place } = item;
  return (
    <WorkLead work={item} line={placeLine(place) ?? cardLine(item)}>
      <span {...chapterIntent}>
        <LinkButton variant="primary" large icon="read" to={place ? readerLink(place.unit_id, item.work_id, place.track_id) : `/works/${item.work_id}`}
                    aria-label={`${t("home.continue")}: ${isolate(item.title)}`}>
          {t("home.continue")}
        </LinkButton>
      </span>
    </WorkLead>
  );
}

function ReadingCard({ item }: { item: LibraryItem }) {
  const cardLine = useCardLine(), placeLine = usePlaceLine();
  return <WorkCard work={item} line={placeLine(item.place, { brief: true }) ?? cardLine(item)} />;
}

function FreshCard({ item, onSeen }: { item: FreshItem; onSeen: () => void }) {
  const { t, errorText } = useI18n();
  const since = useSince();
  const seen = () => {
    api.post(`/api/follows/${item.work_id}/seen`).then(onSeen, (problem: unknown) => toast.error(errorText(problem)));
  };
  return <WorkCard work={item} fresh={item.count} line={since(item.newest_at)}
                   menu={[{ label: t("home.seen"), icon: "check", onSelect: seen }]} />;
}

/** The large cover keeps its room, so the shelves below it do not move when it comes. */
function HomeSkeleton() {
  const bar: ReactNode = <span className="skeleton__bar" />;
  return <>
    <div className="workrow is-loading" aria-hidden="true">
      <div className="workrow__head home__head--waiting" />
      <div className="workrow__scroll workrow__scroll--still">
        <div className="workrow__list">
          <div className="workrow__item workrow__item--lead">
            <div className="worklead">
              <span className="workcard__stand"><span className="cover" /><Ledge /></span>
              <div className="worklead__text home__words--waiting">{bar}{bar}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <WorkRowSkeleton />
  </>;
}

type FirstRunState = { state?: "pending" | "completed"; storage?: unknown[] };

/**
 * First Run is never a gate (Master §29), but nothing else led to it: a fresh install could skip choosing
 * a storage location without knowing, and its first download then failed. While setup is unfinished and
 * there is nowhere to keep files, Home says so once, quietly, with the way through. It stands last, because its
 * answer may come after the shelves and must not push them down.
 */
function SetupNotice() {
  const { t } = useI18n();
  const { account } = useAccounts();
  const { data } = useResource<FirstRunState>("/api/first-run", undefined, { skip: !account.is_manager });
  if (data?.state !== "pending" || !Array.isArray(data.storage) || data.storage.length > 0) return null;
  return (
    <Notice title={t("home.setup.title")} action={<LinkButton to="/first-run">{t("home.setup.action")}</LinkButton>}>
      <p>{t("home.setup.body")}</p>
    </Notice>
  );
}
