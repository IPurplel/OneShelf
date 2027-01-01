/** The direction of a text by its first letter that has one; null when none has (digits, Japanese). */
export function directionFromText(text: string): "ltr" | "rtl" | null {
  const strong = text.match(/[A-Za-z\u0590-\u08ff]/)?.[0];
  return strong ? /[\u0590-\u08ff]/.test(strong) ? "rtl" : "ltr" : null;
}
