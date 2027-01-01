import { useState } from "react";

import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type ReaderSettings } from "@/features/reader/settings";
import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import { Advanced } from "./Advanced";
import { Choice } from "./Choice";
import { NumberSetting } from "./NumberSetting";
import { Panel, Waiting } from "./Panel";
import { useSettings } from "./useSettings";

type Account = { auto_mark_read_threshold: number; remember_per_work: boolean; preload_next: number; preload_previous: number };

/**
 * How a work opens that has no settings of its own. How pages look is kept with the reader on this device; the numbers
 * the library acts on are kept with the account.
 */
export function ReaderSettingsPanel() {
  const { t } = useI18n();
  const { data: account, error, reload, saving, problem, write, choose } = useSettings<Account>("/api/reader/settings");
  const [reader, setReader] = useState<ReaderSettings>(() => loadSettings(null, null) ?? DEFAULT_SETTINGS);

  const change = (update: Partial<ReaderSettings>) => {
    const merged = { ...reader, ...update };
    setReader(merged);
    saveSettings(null, merged);
  };
  const choice = <Name extends "mode" | "direction" | "fit" | "background">(name: Name, values: readonly ReaderSettings[Name][]) => (
    <Choice label={t(`reader.${name}`)} value={reader[name]} onChange={(value) => change({ [name]: value })}
            options={values.map((value) => ({ value, label: t(`reader.${name}.${value}` as StringKey) }))} />
  );

  return <>
    <Panel title={t("settings.reader.pages")} help={t("settings.reader.help")}>
      {choice("mode", ["single", "double", "long_strip"])}
      {choice("direction", ["rtl", "ltr", "vertical"])}
      {choice("fit", ["smart", "width", "height", "original"])}
      {choice("background", ["black", "dark", "white"])}
      <Switch label={t("reader.coverAlone")} hint={t("reader.coverAloneHelp")} on={reader.coverAlone} onChange={(coverAlone) => change({ coverAlone })} />
      <NumberSetting label={t("settings.reader.gap")} unit={t("settings.unit.pixels")} value={reader.gap} min={0} max={64} onSave={(gap) => change({ gap })} />
    </Panel>
    <Panel title={t("settings.reader.progress")}>
      {account === null ? <Waiting error={error} retry={reload} /> : <>
        {problem && <Notice kind="problem">{problem}</Notice>}
        <Switch label={t("settings.reader.rememberPerWork")} hint={t("settings.reader.rememberPerWork.hint")} on={account.remember_per_work} disabled={saving}
                onChange={(remember_per_work) => choose({ remember_per_work }, { ...account, remember_per_work })} />
        <NumberSetting label={t("settings.reader.threshold")} unit="%" min={50} max={100} value={Math.round(account.auto_mark_read_threshold * 100)} disabled={saving}
                       onSave={(value) => write({ auto_mark_read_threshold: value / 100 })} />
        <Advanced label={t("settings.reader.ahead")}>
          <p className="panel__help">{t("settings.reader.ahead.help")}</p>
          <NumberSetting label={t("settings.reader.preloadNext")} min={1} max={50} value={account.preload_next} disabled={saving} onSave={(value) => write({ preload_next: value })} />
          <NumberSetting label={t("settings.reader.preloadPrevious")} min={0} max={50} value={account.preload_previous} disabled={saving} onSave={(value) => write({ preload_previous: value })} />
        </Advanced>
      </>}
    </Panel>
  </>;
}
