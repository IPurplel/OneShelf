import type { useI18n } from "@/i18n/i18n";

/** "Firefox · Android", as the library keeps it, said as people say it. */
export function deviceName(label: string, t: ReturnType<typeof useI18n>["t"]): string {
  const [browser, system] = label.split(" · ");
  return system ? t("account.devices.on", { browser: browser!, system }) : label;
}
