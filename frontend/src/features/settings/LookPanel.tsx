import { useTheme } from "@/app/theme";
import { useI18n } from "@/i18n/i18n";
import { Choice } from "./Choice";
import { Panel } from "./Panel";

/** Language and light: kept on this device, because a phone in bed and a screen at work want different things. */
export function LookPanel() {
  const { t, language, setLanguage } = useI18n();
  const { theme, setTheme } = useTheme();
  return (
    <Panel title={t("settings.onThisDevice")} help={t("settings.onThisDevice.help")}>
      <Choice label={t("settings.language")} value={language} onChange={setLanguage}
              options={[{ value: "ar", label: "العربية", lang: "ar" }, { value: "en", label: "English", lang: "en" }]} />
      <Choice label={t("settings.appearance")} value={theme} onChange={setTheme}
              options={(["system", "light", "dark"] as const).map((value) => ({ value, label: t(`settings.appearance.${value}`) }))} />
    </Panel>
  );
}
