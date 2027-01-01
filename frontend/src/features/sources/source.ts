import type { StringKey } from "@/i18n/strings";
import { CATEGORIES, categoryLabel, languageLabel } from "@/features/search/scopes";

export type Health = "healthy" | "unknown" | "rate_limited" | "reconnect_required" | "catalog_suspicious" | "degraded" | "unavailable";
export type Source = {
  id: string;
  name: string;
  state: "active" | "disabled" | "pending_review" | "failed" | "uninstalled";
  version: string | null;
  trust_label: string;
  channel: string;
  capabilities: string[];
  auth_available: boolean;
  session_state: string;
  can_rollback: boolean;
  category?: string | null;
  languages?: string[];
  /** The worst of its capabilities, from what is on record. */
  health?: Health;
  /** null: no check has succeeded yet. Left out: the library cannot know, which is not "never". */
  last_successful_check_at?: string | null;
};

export type Standing = "works" | "pause" | "down" | "signin" | "off" | "review" | "failed";

/** The one word for a source. Nothing while nobody has asked it for anything: that it works would be a guess. */
export function standing(source: Source): Standing | null {
  if (source.state === "disabled") return "off";
  if (source.state === "pending_review") return "review";
  if (source.state !== "active") return "failed";
  if (source.session_state === "expired") return "signin";
  switch (source.health) {
    case "healthy": return "works";
    case "rate_limited": return "pause";
    case "reconnect_required": return "signin";
    case "catalog_suspicious": case "degraded": case "unavailable": return "down";
    default: return null;
  }
}

const CODES = /^(?:[A-Z]{2,3}(?:[/, +]+[A-Z]{2,3})*|Multi)$/;

/** The name alone: packages write their kind and languages behind it ("MangaDex · Manga · Multi"), which the row says in words. */
export function plainName(name: string): string {
  const parts = name.split(" · ");
  if (parts.length > 1 && CODES.test(parts.at(-1)!)) parts.pop();
  if (parts.length > 1 && CATEGORIES.some((kind) => kind.toLowerCase() === parts.at(-1)!.toLowerCase())) parts.pop();
  return parts.join(" · ");
}

type Described = { category?: string | null; languages?: string[] };

/** Its kind and languages in words, either of them when only one is known, and nothing when neither is. */
export function kindWords({ category, languages }: Described, language: "en" | "ar"): string {
  const words = [category ? categoryLabel(category, language) : null, ...(languages ?? []).map((code) => languageLabel(code, language))];
  return words.filter(Boolean).join(language === "ar" ? "، " : ", ");
}

/** Everything several languages can also be read in this one. */
export const inLanguage = ({ languages }: Described, code: string) =>
  code === "" ? !languages?.length : languages?.some((each) => each.toUpperCase() === code || each.toUpperCase() === "MULTI") ?? false;

/** The kinds and languages found in a list, each with its number, in the order people look for them. */
export function choices(items: readonly Described[], language: "en" | "ar") {
  const place = (kind: string) => { const at = CATEGORIES.findIndex((each) => each === kind); return kind === "" ? 99 : at < 0 ? CATEGORIES.length : at; };
  const kinds = [...new Set(items.map((item) => item.category ?? ""))]
    .sort((a, b) => place(a) - place(b) || categoryLabel(a, language).localeCompare(categoryLabel(b, language), language))
    .map((kind) => ({ value: kind, count: items.filter((item) => (item.category ?? "") === kind).length }));
  const codes = new Set(items.flatMap((item) => item.languages?.length ? item.languages.map((code) => code.toUpperCase()) : [""]));
  const languages = [...codes]
    .sort((a, b) => Number(b === "AR") - Number(a === "AR") || Number(a === "") - Number(b === "") || languageLabel(a, language).localeCompare(languageLabel(b, language), language))
    .map((code) => ({ value: code, count: items.filter((item) => inLanguage(item, code)).length }));
  return { kinds, languages };
}

/** Where an installed source came from, and whether a trusted signature stands behind it. */
export function originKey({ channel, trust_label }: Pick<Source, "channel" | "trust_label">): StringKey | null {
  if (channel === "bundled") return "sources.origin.bundled";
  if (channel === "upload") return "sources.origin.upload";
  if (channel !== "registry") return null;
  return trust_label === "official" ? "sources.origin.official" : trust_label === "verified_community" ? "sources.origin.verified" : "sources.origin.community";
}

/** The direction most of a description is written in: many are English and open with an Arabic name. */
export function mostlyIn(text: string): "ltr" | "rtl" {
  const count = (letters: RegExp) => text.match(letters)?.length ?? 0;
  return count(/[\u0590-\u08ff]/g) > count(/[A-Za-z]/g) ? "rtl" : "ltr";
}
