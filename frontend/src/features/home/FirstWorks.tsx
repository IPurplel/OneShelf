import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import type { HomeResponse } from "@/api/types";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { SearchField } from "@/components/Field";
import { WorkGrid, WorkGridSkeleton } from "@/components/WorkGrid";
import { ResultCard } from "@/features/search/ResultCard";
import { useI18n } from "@/i18n/i18n";

const TO_START_WITH = 3;

/**
 * A shelf with nothing on it yet: what to do, and three works of the sources to do it with. They are what the sources
 * themselves show first; when no source has anything to show, the search field is enough.
 */
export function FirstWorks({ mayImport }: { mayImport: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const { data, loading } = useResource<HomeResponse>("/api/home");
  const offered = [...(data?.trending ?? []), ...(data?.latest ?? [])];
  // A cover says more than a name: works that have one come first.
  const first = [...new Map([...offered.filter((work) => work.cover_url), ...offered].map((work) => [work.work_id ?? work.title, work])).values()]
    .slice(0, TO_START_WITH);
  return (
    <div className="firstworks">
      <h2 className="firstworks__title">{t("home.start.title")}</h2>
      <p className="firstworks__body">{t("home.start.body")}</p>
      <form className="firstworks__search" role="search" aria-label={t("home.start.title")} onSubmit={(event) => {
        event.preventDefault();
        if (query.trim() !== "") navigate(`/discover?${new URLSearchParams({ q: query.trim() })}`);
      }}>
        <SearchField large label={t("nav.searchField")} value={query} onChange={setQuery} />
        <Button type="submit" variant="primary" large>{t("home.start.search")}</Button>
      </form>
      {(loading || first.length > 0) && (
        <div className="firstworks__works">
          <h3 className="firstworks__from">{t("home.start.from")}</h3>
          {loading ? <WorkGridSkeleton count={TO_START_WITH} />
            : <WorkGrid label={t("home.start.from")}>{first.map((work) => <ResultCard key={work.work_id ?? work.title} result={work} />)}</WorkGrid>}
        </div>
      )}
      {mayImport && <Link className="firstworks__import" to="/settings/storage">{t("home.start.import")}</Link>}
    </div>
  );
}
