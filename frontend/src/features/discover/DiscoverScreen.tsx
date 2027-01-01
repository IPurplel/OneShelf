import { useAccounts } from "@/app/accounts";
import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { WorkGridSkeleton } from "@/components/WorkGrid";
import { useManagerNames } from "@/features/profiles/managers";
import { useI18n } from "@/i18n/i18n";
import { Picks } from "./Picks";
import { type DiscoverSource, SourceBrowser } from "./SourceBrowser";
import "./discover.css";

/**
 * Explore before anything is searched for (docs/adr/0004-discover.md): a pick for who cannot decide, and each source's
 * own Latest and Popular lists. The order is always the source's; OneShelf ranks nothing here and says where every
 * suggestion came from.
 */
export function DiscoverScreen() {
  const { t } = useI18n();
  const { account, accounts } = useAccounts();
  const managers = useManagerNames();
  const { data, error, loading, reload } = useResource<{ sources: DiscoverSource[]; all_off?: boolean }>("/api/discover/sources");
  const sources = data?.sources ?? [];
  const why = data?.all_off ? "discover.allOff" : "discover.noSources";
  return <>
    <Picks sources={data === null || sources.length > 0} />
    {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>}
    {loading && data === null && <WorkGridSkeleton />}
    {data !== null && sources.length === 0 && (
      <Empty title={t(why)} action={account.is_manager && <LinkButton to="/sources">{t("nav.sources")}</LinkButton>}>
        {account.is_manager ? t(`${why}.body`) : t(`${why}.ask`, { names: managers(accounts) ?? t("managers.unnamed") })}
      </Empty>
    )}
    {sources.length > 0 && <SourceBrowser sources={sources} />}
  </>;
}
