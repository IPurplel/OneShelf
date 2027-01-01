import type { Account } from "@/api/types";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";

/** Whom to ask, by name: "Sara or Omar". `but` is left out, for a manager who cannot help themselves. */
export function useManagerNames(): (accounts: readonly Account[], but?: string) => string | null {
  const { t, language } = useI18n();
  return (accounts, but) => {
    const managers = accounts.filter((each) => each.is_manager && each.id !== but);
    if (managers.length === 0) return null;
    return new Intl.ListFormat(language, { type: "disjunction" }).format(managers.map((each) => (each.name ? isolate(each.name) : t("managers.unnamed"))));
  };
}
