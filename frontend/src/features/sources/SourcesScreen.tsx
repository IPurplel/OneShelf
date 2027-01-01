import { useEffect, useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { useAccounts } from "@/app/accounts";
import { useLive } from "@/app/live";
import { Button, LinkButton } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Empty } from "@/components/Empty";
import { Icon } from "@/components/Icon";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { Switch } from "@/components/Switch";
import { toast } from "@/components/Toast";
import { BackToMe } from "@/features/me/BackToMe";
import { useI18n } from "@/i18n/i18n";
import { Filters, matches, NO_FILTER } from "./Filters";
import { LoginSession } from "./LoginSession";
import { plainName } from "@/lib/sourceName";
import { kindWords, standing, type Source } from "./source";
import { SourceDetails } from "./SourceDetails";
import "./sources.css";

/** Fewer than these are seen at a glance. */
const MANY = 8;

type Doing = { what: "details" | "signin" | "remove"; id: string };

/** Where the works come from: one line and one switch for each source, and everything else inside. */
export function SourcesScreen() {
  const { t, number, language, errorText } = useI18n();
  const { account } = useAccounts();
  const { data, error, reload } = useResource<{ sources: Source[] }>("/api/sources", undefined, { skip: !account.is_manager });
  const [filter, setFilter] = useState(NO_FILTER);
  const [doing, setDoing] = useState<Doing | null>(null);
  /** What was just switched, until the library has said the same. */
  const [switching, setSwitching] = useState<Record<string, { on: boolean; done?: true }>>({});
  useEffect(() => { setSwitching((all) => Object.fromEntries(Object.entries(all).filter(([, { done }]) => !done))); }, [data]);
  const [busy, setBusy] = useState(false);
  // A session that ends, or a source that stops answering, shows here without a refresh.
  useLive(["source.session", "source.health"], reload);

  // A removed source keeps its record, but it is not here any more: "Add sources" offers it again.
  const sources = (data?.sources ?? []).filter((source) => source.state !== "uninstalled")
    .sort((a, b) => plainName(a.name).localeCompare(plainName(b.name), language));
  const shown = sources.filter((source) => matches(source, filter));
  const chosen = doing && sources.find((source) => source.id === doing.id);

  const act = async (request: () => Promise<unknown>, said?: string) => {
    setBusy(true);
    try {
      await request();
      if (said) toast.success(said);
      return true;
    } catch (failure) {
      toast.error(errorText(failure));
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  };
  const turn = async (source: Source, on: boolean) => {
    setSwitching((all) => ({ ...all, [source.id]: { on } }));
    try {
      await api.post(`/api/sources/${source.id}/${on ? "enable" : "disable"}`);
      setSwitching((all) => ({ ...all, [source.id]: { on, done: true } }));
      reload();
    } catch (failure) {
      toast.error(errorText(failure));
      setSwitching(({ [source.id]: _, ...rest }) => rest);
    }
  };
  const isOn = (source: Source) => switching[source.id]?.on ?? source.state === "active";

  if (!account.is_manager) {
    return <section className="screen screen--narrow"><BackToMe /><Empty level={1} title={t("sources.title")} action={<LinkButton to="/me">{t("me.title")}</LinkButton>}>{t("error.code.managerRequired")}</Empty></section>;
  }
  return (
    <section className="screen screen--narrow">
      <BackToMe />
      <div className="screen__head">
        <h1 className="screen__title">{t("sources.title")}</h1>
        <div className="screen__actions"><LinkButton variant="primary" icon="plus" to="/sources/add">{t("sources.add")}</LinkButton></div>
      </div>

      {data === null && error === null && <Skeleton shape="rows" />}
      {error !== null && <Notice kind="problem" action={<Button onClick={reload}>{t("offline.retry")}</Button>}>{error}</Notice>}
      {data !== null && sources.length === 0 && (
        <Empty title={t("sources.empty.title")} action={<LinkButton to="/sources/add">{t("sources.add")}</LinkButton>}>{t("sources.empty")}</Empty>
      )}
      {sources.length > MANY && <Filters items={sources} filter={filter} onChange={setFilter} />}
      {sources.length > MANY && <p className="visually-hidden" role="status">{t("sources.count", { shown: number(shown.length), total: number(sources.length) })}</p>}
      {sources.length > 0 && shown.length === 0 && (
        <Empty title={t("sources.noMatch")} action={<Button onClick={() => setFilter(NO_FILTER)}>{t("sources.filter.clear")}</Button>} />
      )}

      {shown.length > 0 && (
        <ul className="sourcelist">
          {shown.map((source) => {
            const name = plainName(source.name);
            const on = isOn(source);
            // The switch itself says that a source is off.
            const state = on ? (source.state === "active" ? standing(source) : null) : source.state === "disabled" || source.state === "active" ? null : standing(source);
            return (
              <li key={source.id} className="sourcelist__row">
                <button type="button" className="sourcelist__open" aria-haspopup="dialog" onClick={() => setDoing({ what: "details", id: source.id })}>
                  <span className="sourcelist__words">
                    <span className="sourcelist__name"><bdi>{name}</bdi></span>
                    <span className="sourcelist__facts">
                      {kindWords(source, language) && <span>{kindWords(source, language)}</span>}
                      {state && <span className="sourcelist__state" data-state={state}>{t(`sources.is.${state}`)}</span>}
                    </span>
                  </span>
                  <Icon name="chevronEnd" size={18} />
                </button>
                {source.state === "pending_review" ? <LinkButton to="/sources/add">{t("sources.review")}</LinkButton>
                  : <Switch hideLabel label={name} on={on} onChange={(next) => void turn(source, next)} />}
              </li>
            );
          })}
        </ul>
      )}

      {chosen && doing.what === "details" && (
        <SourceDetails source={chosen} on={isOn(chosen)} busy={busy} onClose={() => setDoing(null)} onTurn={(on) => void turn(chosen, on)}
                       onSignIn={() => setDoing({ what: "signin", id: chosen.id })} onRemove={() => setDoing({ what: "remove", id: chosen.id })} onChanged={reload}
                       onSignOut={() => void act(() => api.delete(`/api/sources/${chosen.id}/session`), t("sources.signedOut"))}
                       onRollback={() => void act(() => api.post(`/api/sources/${chosen.id}/rollback`), t("sources.rolledBack"))} />
      )}
      {chosen && doing.what === "signin" && (
        <LoginSession sourceId={chosen.id} sourceName={plainName(chosen.name)} onClose={() => { setDoing({ what: "details", id: chosen.id }); reload(); }} />
      )}
      {chosen && doing.what === "remove" && (
        <ConfirmDialog title={t("sources.remove.title", { name: plainName(chosen.name) })} body={t("sources.remove.body")} confirmLabel={t("sources.remove")} danger busy={busy}
                       onCancel={() => setDoing({ what: "details", id: chosen.id })}
                       onConfirm={() => void act(() => api.delete(`/api/sources/${chosen.id}`), t("sources.removed", { name: plainName(chosen.name) })).then((done) => { if (done) setDoing(null); })} />
      )}
    </section>
  );
}
