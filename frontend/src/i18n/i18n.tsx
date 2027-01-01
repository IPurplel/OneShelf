import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { DIRECTION, LANGUAGES, loadWords, wordsOf } from "./strings";
import type { Language, StringKey } from "./strings";
import { toast } from "@/components/Toast";
import { apiErrorText } from "./apiErrors";

/** A counted phrase: every `<base>.other` key names one, with `.zero/.one/.two/.few/.many` beside it as needed. */
export type PluralKey = { [K in StringKey]: K extends `${infer Base}.other` ? Base : never }[StringKey];

type Values = Record<string, string | number>;

type I18n = {
  language: Language;
  direction: "ltr" | "rtl";
  t: (key: StringKey, values?: Values) => string;
  /**
   * The form of a counted phrase this language needs for `count` (Arabic has six), with `{count}` written
   * in the language's own digits. Falls back to `<base>.other`.
   */
  tn: (base: PluralKey, count: number, values?: Values) => string;
  /** A number in the language's own digits. */
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
  /** A share (0 to 1) as a whole percentage. Something begun is never "0%", and only the end is "100%". */
  percent: (share: number) => string;
  /** A day or a moment; say which parts with `options` ("medium" date by default). */
  date: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) => string;
  /** What a failed request means for the person, in their language (see apiErrors.ts). */
  errorText: (error: unknown) => string;
  setLanguage: (language: Language) => void;
  toggleLanguage: () => void;
};

const fill = (template: string, values?: Values) => !values ? template : Object.entries(values).reduce(
  (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)), template);

const I18nContext = createContext<I18n | null>(null);
const STORAGE_KEY = "oneshelf.language";

/** Chosen as the script in index.html chooses it. */
export function initialLanguage(): Language {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored && (LANGUAGES as string[]).includes(stored)) return stored as Language;
  } catch {
    // Private windows and blocked storage are normal; fall through to the browser's preference.
  }
  return navigator.language?.startsWith("ar") ? "ar" : "en";
}

export function I18nProvider({ children, language: preferred }: { children: ReactNode; language?: Language }) {
  const [language, setLanguageState] = useState<Language>(() => preferred ?? initialLanguage());
  const direction = DIRECTION[language];

  // With the words, not a frame after them: index.html has said it for the first page, this is for a change.
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = direction;
  }, [language, direction]);

  const wanted = useRef(language);
  const setLanguage = useCallback(async (next: Language) => {
    wanted.current = next;
    try {
      await loadWords(next);
    } catch {
      // The words could not be fetched: it stays as it is, and says why in the words it has.
      wanted.current = language;
      toast.error(wordsOf(language)["state.offline"]);
      return;
    }
    if (wanted.current !== next) return;      // changed again while these were on their way
    setLanguageState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // A remembered language is a convenience, never a requirement.
    }
  }, [language]);

  const value = useMemo<I18n>(() => {
    const words = wordsOf(language);
    const t = (key: StringKey, values?: Values) => fill(words[key] ?? key, values);
    const rules = new Intl.PluralRules(language);
    const numbers = new Intl.NumberFormat(language);
    // Making one costs more than using it a hundred times, and a long list of chapters asks for the same few.
    const kept = new Map<string, { format: (value: never) => string }>();
    const keep = <One extends { format: (value: never) => string }>(key: string, make: () => One): One => {
      if (!kept.has(key)) kept.set(key, make());
      return kept.get(key) as One;
    };
    const numbersLike = (options: Intl.NumberFormatOptions) => keep(`n${JSON.stringify(options)}`, () => new Intl.NumberFormat(language, options));
    const table = words as Record<string, string>;
    const tn = (base: PluralKey, count: number, values?: Values) => {
      const template = table[`${base}.${rules.select(count)}`] ?? table[`${base}.other`] ?? base;
      return fill(template, { count: numbers.format(count), ...values });
    };
    return {
      language,
      direction,
      setLanguage: (next) => void setLanguage(next),
      toggleLanguage: () => void setLanguage(language === "en" ? "ar" : "en"),
      t,
      tn,
      number: (value, options) => (options ? numbersLike(options) : numbers).format(value),
      percent: (share) => numbersLike({ style: "percent" })
        .format(share >= 1 ? 1 : share <= 0 ? 0 : Math.min(0.99, Math.max(0.01, share))),
      date: (value, options = { dateStyle: "medium" }) => keep(`d${JSON.stringify(options)}`, () => new Intl.DateTimeFormat(language, options)).format(new Date(value)),
      errorText: (error: unknown) => apiErrorText(error, language, t),
    };
  }, [language, direction, setLanguage]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const context = useContext(I18nContext);
  if (context === null) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}
