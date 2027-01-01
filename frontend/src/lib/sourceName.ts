import { CATEGORIES } from "@/features/search/scopes";

const CODES = /^(?:[A-Z]{2,3}(?:[/, +]+[A-Z]{2,3})*|Multi)$/;

/** The name alone: packages write their kind and languages behind it ("MangaDex · Manga · Multi"), which the row says in words. */
export function plainName(name: string): string {
  const parts = name.split(" · ");
  if (parts.length > 1 && CODES.test(parts.at(-1)!)) parts.pop();
  if (parts.length > 1 && CATEGORIES.some((kind) => kind.toLowerCase() === parts.at(-1)!.toLowerCase())) parts.pop();
  return parts.join(" · ");
}
