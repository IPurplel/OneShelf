import { directionFromText } from "@/lib/textDirection";

const COLOURS = ["pine", "sea", "violet", "rose", "amber", "clay", "slate", "sky"];

/** A plain book with its title on it, for a work without a picture. Always the same colour for the same title. */
export function CoverPlaceholder({ title }: { title: string }) {
  let hash = 5381;
  for (const character of title) hash = ((hash * 33) ^ (character.codePointAt(0) ?? 0)) >>> 0;
  return <span className="cover-placeholder" data-color={COLOURS[hash % COLOURS.length]} data-title={title} aria-hidden="true"
    dir={directionFromText(title) ?? undefined} />;
}
