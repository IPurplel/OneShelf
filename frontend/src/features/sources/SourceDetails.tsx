import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { Switch } from "@/components/Switch";
import { RepairSource } from "@/features/generator/RepairSource";
import { Advanced } from "@/features/settings/Advanced";
import { useI18n } from "@/i18n/i18n";
import { capabilityWords } from "@/i18n/sourceLabels";
import { plainName } from "@/lib/sourceName";
import { kindWords, originKey, standing, type Source } from "./source";

type HealthState = { capabilities: Record<string, { state: string; hint: string | null }> };

/** One source: how it is doing and what to do about it first, what it is after that, and what few people need last. */
export function SourceDetails({ source, on, busy, onClose, onTurn, onSignIn, onSignOut, onRollback, onRemove, onChanged }: {
  source: Source; on: boolean; busy: boolean; onClose: () => void; onTurn: (on: boolean) => void; onSignIn: () => void; onSignOut: () => void;
  onRollback: () => void; onRemove: () => void; onChanged: () => void;
}) {
  const { t, language, date } = useI18n();
  const active = source.state === "active";
  const state = standing(source);
  const { data: health } = useResource<HealthState>(`/api/sources/${source.id}/health/state`, undefined, { skip: !active });
  const ailing = Object.entries(health?.capabilities ?? {}).filter(([, each]) => !["healthy", "unknown"].includes(each.state));
  const changed = ailing.some(([, { hint }]) => hint === "plugin_update_may_be_needed");
  const origin = originKey(source);
  const signedIn = source.session_state === "connected";
  const checked = source.last_successful_check_at;
  const kind = kindWords(source, language);

  return (
    <Sheet title={plainName(source.name)} onClose={onClose}>
      <div className="stack">
        {source.state !== "pending_review" && <Switch label={t("sources.use")} hint={t("sources.use.hint")} on={on} onChange={onTurn} />}
        {(state === "down" || state === "pause" || state === "signin" || state === "failed" || state === "review") && (
          <Notice kind={state === "pause" || state === "review" ? undefined : "problem"} title={t(`sources.is.${state}`)}
                  action={state === "signin" && source.auth_available && active ? <Button variant="primary" onClick={onSignIn}>{t("sources.signIn")}</Button> : undefined}>
            {t(state === "down" && changed ? "sources.why.changed" : `sources.why.${state}`)}
            {state === "down" && ailing.length > 0 && <> {t("sources.why.parts", { parts: capabilityWords(ailing.map(([name]) => name), t, language) })}</>}
          </Notice>
        )}

        <dl className="details">
          {state === "works" && <div className="details__pair"><dt>{t("sources.state")}</dt><dd>{t("sources.is.works")}</dd></div>}
          {kind && <div className="details__pair"><dt>{t("sources.kind")}</dt><dd>{kind}</dd></div>}
          <div className="details__pair"><dt>{t("sources.lastSuccess")}</dt><dd>{checked === null ? t("sources.neverChecked")
            : checked === undefined || !Number.isFinite(Date.parse(checked)) ? t("sources.checkUnknown")
            : <time dateTime={checked}>{date(checked, { dateStyle: "medium", timeStyle: "short" })}</time>}</dd></div>
          {source.capabilities.length > 0 && <div className="details__pair"><dt>{t("sources.capabilities")}</dt><dd>{capabilityWords(source.capabilities, t, language)}</dd></div>}
          {source.auth_available && <div className="details__pair"><dt>{t("sources.account")}</dt><dd>{t(signedIn ? "sources.account.in" : source.session_state === "expired" ? "sources.account.expired" : "sources.account.out")}</dd></div>}
        </dl>

        <div className="panel__actions">
          {source.auth_available && active && state !== "signin" && !signedIn && <Button onClick={onSignIn}>{t("sources.signIn")}</Button>}
          {source.auth_available && ["connected", "expired"].includes(source.session_state) && <Button busy={busy} onClick={onSignOut}>{t("sources.signOut")}</Button>}
          <Button icon="trash" onClick={onRemove}>{t("sources.remove")}</Button>
        </div>

        <div>
          {active && <Advanced label={t("repair.title")}><RepairSource id={source.id} name={plainName(source.name)} onRepaired={onChanged} /></Advanced>}
          <Advanced label={t("sources.package")}>
            <dl className="details">
              <div className="details__pair"><dt>{t("sources.version")}</dt><dd><bdi dir="ltr">{source.version ?? "—"}</bdi></dd></div>
              {origin && <div className="details__pair"><dt>{t("sources.origin")}</dt><dd>{t(origin)}</dd></div>}
              <div className="details__pair"><dt>{t("sources.id")}</dt><dd><code dir="ltr">{source.id}</code></dd></div>
            </dl>
            {source.can_rollback && <div className="panel__actions"><Button busy={busy} onClick={onRollback}>{t("sources.rollback")}</Button></div>}
          </Advanced>
        </div>
      </div>
    </Sheet>
  );
}
