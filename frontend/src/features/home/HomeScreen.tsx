import { useResource } from "@/api/useApi";
import { useAccounts } from "@/app/accounts";
import type { HomeResponse, ShelfResponse } from "@/api/types";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { useCardLine, WorkCard } from "@/components/WorkCard";
import { WorkRowSkeleton } from "@/components/WorkGrid";
import { WorkLead, WorkRow } from "@/components/WorkRow";
import { ResultCard } from "@/features/search/ResultCard";
import { useI18n } from "@/i18n/i18n";
import { useLive } from "@/app/live";
import { GoalsCard } from "./GoalsCard";
import "./home.css";

/**
 * Home (Master §31, §32.3–32.5): first the book you are in, then the other places you left off, then what is new.
 *
 * Every shelf exists only when something real is behind it. Nothing here invents a book, a statistic or a
 * popularity score, and choosing the first work costs no network request: the library picks it.
 */
export function HomeScreen() {
  const { t } = useI18n();
  const cardLine = useCardLine();
  const { data, error, reload } = useResource<HomeResponse>("/api/home");
  useLive(["shelf.changed"], reload);

  if (error !== null) {
    return (
      <section className="screen">
        <h1 className="screen__title">{t("home.welcome")}</h1>
        <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>
      </section>
    );
  }

  if (data === null) {
    return (
      <section className="screen">
        <h1 className="screen__title">{t("home.welcome")}</h1>
        <WorkRowSkeleton />
      </section>
    );
  }

  const [current, ...others] = data.continue_reading;
  const first = current ?? data.hero;
  const hasAnything = first !== undefined && first !== null || data.trending.length > 0
    || data.latest.length > 0 || data.recently_added.length > 0;

  return (
    <section className="screen">
      <h1 className="screen__title">{t("home.welcome")}</h1>
      <SetupNotice />

      {first && (
        <WorkRow title={current ? t("home.now") : data.hero?.reason === "pinned" ? t("home.pinned") : t("home.discovery")} to="/shelf"
                 lead={(
                   <WorkLead work={first} line={cardLine(first)}>
                     {first.work_id && <LinkButton variant="primary" large to={`/works/${first.work_id}`}>{t(current ? "home.continue" : "work.open")}</LinkButton>}
                   </WorkLead>
                 )}>
          {others.map((item) => <WorkCard key={item.work_id} work={item} />)}
        </WorkRow>
      )}

      <GoalsCard />

      {data.trending.length > 0 && (
        <WorkRow title={t("home.trending")} to="/discover">
          {data.trending.map((result) => <ResultCard key={result.work_id ?? result.title} result={result} />)}
        </WorkRow>
      )}
      {data.latest.length > 0 && (
        <WorkRow title={t("home.latest")} to="/discover">
          {data.latest.map((result) => <ResultCard key={result.work_id ?? result.title} result={result} />)}
        </WorkRow>
      )}
      {data.recently_added.length > 0 && (
        <WorkRow title={t("home.recent")} to="/shelf">
          {data.recently_added.map((item) => <WorkCard key={item.work_id} work={item} />)}
        </WorkRow>
      )}
      <LocalShelf view="downloaded" title={t("shelf.view.downloaded")} />
      <LocalShelf view="favorites" title={t("shelf.view.favorites")} />

      {(current !== undefined || data.recently_added.length > 0) && (
        <div><LinkButton to="/discover">{t("discover.surprise.library.title")}</LinkButton></div>
      )}
      {!hasAnything && <EmptyLibrary />}
    </section>
  );
}

/**
 * Shelves drawn from the library itself (what is on this device, what you love), so Home is never a
 * one-shelf page while the library holds more. No network request: these come from My Shelf.
 */
function LocalShelf({ view, title }: { view: "downloaded" | "favorites"; title: string }) {
  const { data, reload } = useResource<ShelfResponse>("/api/shelf", { view });
  useLive(["shelf.changed"], reload);
  const entries = (data?.entries ?? []).slice(0, 12);
  if (entries.length === 0) return null;
  return (
    <WorkRow title={title} to={`/shelf?view=${view}`}>
      {entries.map((entry) => <WorkCard key={entry.work_id} work={{ ...entry, fraction: entry.read_fraction }} />)}
    </WorkRow>
  );
}

type FirstRunState = { state?: "pending" | "completed"; storage?: unknown[] };

/**
 * First Run is never a gate (Master §29), but nothing else led to it: a fresh install could skip choosing
 * a storage location without knowing, and its first download then failed. While setup is unfinished and
 * there is nowhere to keep files, Home says so once, quietly, with the way through.
 */
function SetupNotice() {
  const { t } = useI18n();
  const { account } = useAccounts();
  const { data } = useResource<FirstRunState>("/api/first-run", undefined, { skip: !account.is_manager });
  if (data?.state !== "pending" || !Array.isArray(data.storage) || data.storage.length > 0) return null;
  return (
    <Notice title={t("home.setup.title")} action={<LinkButton variant="primary" to="/first-run">{t("home.setup.action")}</LinkButton>}>
      <p>{t("home.setup.body")}</p>
    </Notice>
  );
}

function EmptyLibrary() {
  const { t } = useI18n();
  return (
    <Empty title={t("home.empty.title")} action={<>
      <LinkButton variant="primary" to="/discover">{t("home.empty.search")}</LinkButton>
      <LinkButton to="/settings/storage">{t("home.empty.import")}</LinkButton>
    </>}>
      {t("home.empty.body")}
    </Empty>
  );
}
