import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { useI18n } from "@/i18n/i18n";
import { Panel, Waiting } from "./Panel";
import { useSettings } from "./useSettings";

/** OneShelf says things under the bell and nowhere else. Only whether a source that came back is worth saying is a choice. */
export function NotificationSettingsPanel() {
  const { t } = useI18n();
  const { data, error, reload, saving, problem, choose } = useSettings<{ source_recovered: boolean }>("/api/notifications/settings");
  return (
    <Panel title={t("settings.notifications.where")} help={t("settings.notifications.help")}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      {data === null ? <Waiting error={error} retry={reload} />
        : <Switch label={t("settings.notifications.recovered")} hint={t("settings.notifications.recoveredHelp")} on={data.source_recovered} disabled={saving}
                  onChange={(source_recovered) => choose({ source_recovered }, { source_recovered })} />}
      <p className="panel__help">{t("settings.notifications.history")}</p>
    </Panel>
  );
}
