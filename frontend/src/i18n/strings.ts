/**
 * UI strings. Arabic and English are peers: the UI direction follows the language (Master §2.3).
 *
 * Each language is a file of its own, and a page fetches the one it speaks. index.html asks for it together with the
 * app, so nothing waits for it; the other one comes when somebody changes the language.
 */
export type StringKey = keyof typeof import("./words/en").default;
export type Language = "en" | "ar";
export type Words = Readonly<Record<StringKey, string>>;
export const LANGUAGES: Language[] = ["en", "ar"];
export const DIRECTION: Record<Language, "ltr" | "rtl"> = { en: "ltr", ar: "rtl" };

const FETCH: Record<Language, () => Promise<{ default: Words }>> = {
  en: () => import("./words/en"),
  ar: () => import("./words/ar"),
};
const here: Partial<Record<Language, Words>> = {};

export async function loadWords(language: Language): Promise<void> {
  here[language] ??= (await FETCH[language]()).default;
}

/** The words of a language that has been loaded: main.tsx and a change of language wait for that before drawing. */
export function wordsOf(language: Language): Words {
  const words = here[language];
  if (words === undefined) throw new Error(`The words for "${language}" are not loaded`);
  return words;
}
