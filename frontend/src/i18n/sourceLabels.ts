import type { StringKey } from "./strings";

type Translate = (key: StringKey) => string;
/** In the order somebody meets them. */
const CAPABILITIES = new Set(["search", "work", "catalog", "reader", "downloads", "latest", "trending", "listing", "health", "check_session"]);

const readable = (value: string) => value.replaceAll("_", " ");

export function capabilityLabel(value: string, t: Translate): string {
  return CAPABILITIES.has(value) ? t(`sources.capability.${value}` as StringKey) : readable(value);
}

/** What a source can do, for a person: that it can check itself, or hold a session, is not a thing to do with it. */
export function capabilityWords(names: readonly string[], t: Translate, language: "en" | "ar"): string {
  const order = [...CAPABILITIES];
  const place = (name: string) => (CAPABILITIES.has(name) ? order.indexOf(name) : order.length);
  return names.filter((name) => name !== "health" && name !== "check_session").sort((a, b) => place(a) - place(b)).map((name) => capabilityLabel(name, t)).join(language === "ar" ? "، " : ", ");
}
