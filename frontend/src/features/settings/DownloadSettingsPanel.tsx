import { Select } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { useI18n } from "@/i18n/i18n";
import { Advanced } from "./Advanced";
import { Choice } from "./Choice";
import { NumberSetting } from "./NumberSetting";
import { Panel, Waiting } from "./Panel";
import { useSettings } from "./useSettings";

type Settings = {
  auto_download: { enabled: boolean; mode: "current" | "read_ahead"; read_ahead: number };
  keep_partial_on_cancel: boolean;
  extraction: { method: (typeof METHODS)[number] | null; mode: (typeof FALLBACKS)[number] };
};
const METHODS = ["direct", "html_api", "reader_media", "browser"] as const;
const FALLBACKS = ["preferred_ask", "strict", "automatic"] as const;

const PATH = "/api/downloads/settings";

/** Reading is not downloading: nothing is kept until it is asked for. Each person decides it for what they read. */
export function WhileReadingPanel() {
  const { t } = useI18n();
  const { data, error, reload, saving, problem, write, choose } = useSettings<Settings>(PATH);
  const auto = data?.auto_download;
  const change = (part: Partial<Settings["auto_download"]>) => choose({ auto_download: part }, { ...data!, auto_download: { ...auto!, ...part } });
  return (
    <Panel title={t("settings.downloads.auto")}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      {!auto ? <Waiting error={error} retry={reload} height={48} /> : <>
        <Switch label={t("settings.downloads.auto.switch")} hint={t("settings.downloads.autoHelp")} on={auto.enabled} disabled={saving} onChange={(enabled) => change({ enabled })} />
        {auto.enabled && <Choice label={t("settings.downloads.reach")} value={auto.mode} disabled={saving} onChange={(mode) => change({ mode })}
                                 options={(["current", "read_ahead"] as const).map((value) => ({ value, label: t(`settings.downloads.mode.${value}`) }))} />}
        {auto.enabled && auto.mode === "read_ahead" && <NumberSetting label={t("settings.downloads.readAhead")} value={auto.read_ahead} min={1} max={20}
                                                                      disabled={saving} onSave={(read_ahead) => write({ auto_download: { read_ahead } })} />}
      </>}
    </Panel>
  );
}

/** What holds for everybody's downloads. How a file is taken from a site is for the day it fails, so it is folded away. */
export function FetchingPanel() {
  const { t } = useI18n();
  const { data, error, reload, saving, problem, choose } = useSettings<Settings>(PATH);
  const change = (part: Partial<Settings["extraction"]>) => choose({ extraction: part }, { ...data!, extraction: { ...data!.extraction, ...part } });
  return (
    <Panel title={t("settings.downloads.fetching")}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      {data === null ? <Waiting error={error} retry={reload} /> : <>
        <Switch label={t("settings.downloads.keepPartial")} hint={t("settings.downloads.keepPartialHelp")} on={data.keep_partial_on_cancel}
                disabled={saving} onChange={(keep_partial_on_cancel) => choose({ keep_partial_on_cancel }, { ...data, keep_partial_on_cancel })} />
        <Advanced label={t("settings.downloads.fetching.ways")}>
          <p className="panel__help">{t("settings.downloads.fetching.help")}</p>
          <Select label={t("settings.downloads.method")} value={data.extraction.method ?? "auto"} disabled={saving} onChange={(method) => change({ method: method === "auto" ? null : method })}
                  options={(["auto", ...METHODS] as const).map((value) => ({ value, label: t(`settings.downloads.method.${value}`) }))} />
          <Choice label={t("settings.downloads.fallback")} value={data.extraction.mode} disabled={saving} onChange={(mode) => change({ mode })}
                  options={FALLBACKS.map((value) => ({ value, label: t(`settings.downloads.fallback.${value}`), hint: t(`settings.downloads.fallback.${value}Help`) }))} />
        </Advanced>
      </>}
    </Panel>
  );
}
