import { SearchField, Select } from "@/components/Field";
import { categoryLabel, languageLabel } from "@/features/search/scopes";
import { useI18n } from "@/i18n/i18n";
import { plainName } from "@/lib/sourceName";
import { choices, inLanguage } from "./source";

export const ALL = "*";
export type Filter = { name: string; kind: string; language: string };
export const NO_FILTER: Filter = { name: "", kind: ALL, language: ALL };

type Item = { name: string; category?: string | null; languages?: string[] };

export function matches(item: Item, filter: Filter): boolean {
  return (filter.kind === ALL || (item.category ?? "") === filter.kind) && (filter.language === ALL || inLanguage(item, filter.language))
    && plainName(item.name).toLocaleLowerCase().includes(filter.name.trim().toLocaleLowerCase());
}

/** A list of more than a hundred is only usable when it can be made short. */
export function Filters({ items, filter, onChange }: { items: readonly Item[]; filter: Filter; onChange: (filter: Filter) => void }) {
  const { t, number, language } = useI18n();
  const { kinds, languages } = choices(items, language);
  const counted = (label: string, count: number) => t("sources.filter.counted", { label, count: number(count) });
  return (
    <div className="sourcefilter" role="group" aria-label={t("sources.filter")}>
      <SearchField label={t("sources.filter.name")} value={filter.name} onChange={(name) => onChange({ ...filter, name })} />
      <Select hideLabel label={t("sources.filter.kind")} value={filter.kind} onChange={(kind) => onChange({ ...filter, kind })}
              options={[{ value: ALL, label: t("sources.filter.allKinds") },
                ...kinds.map(({ value, count }) => ({ value, label: counted(value ? categoryLabel(value, language) : t("sources.filter.noKind"), count) }))]} />
      <Select hideLabel label={t("sources.filter.language")} value={filter.language} onChange={(code) => onChange({ ...filter, language: code })}
              options={[{ value: ALL, label: t("sources.filter.allLanguages") },
                ...languages.map(({ value, count }) => ({ value, label: counted(value ? languageLabel(value, language) : t("language.unknown"), count) }))]} />
    </div>
  );
}
