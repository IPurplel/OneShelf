import type { IconName } from "@/components/Icon";
import type { StringKey } from "@/i18n/strings";

export type Place = { path: string; label: StringKey; icon: IconName };

/** Three places about works, and what is yours behind your book. */
export const PLACES: readonly Place[] = [
  { path: "/", label: "nav.home", icon: "home" },
  { path: "/discover", label: "nav.discover", icon: "discover" },
  { path: "/shelf", label: "nav.shelf", icon: "shelf" },
];
export const ACCOUNT_PLACE: Place = { path: "/me", label: "nav.me", icon: "people" };

/** The pages behind your book, and the name each of them has everywhere. */
export const BEHIND_YOUR_BOOK = [
  { path: "/stats", label: "nav.stats", icon: "stats" },
  { path: "/history", label: "nav.history", icon: "history" },
  { path: "/quotes", label: "nav.quotes", icon: "quote" },
  { path: "/downloads", label: "nav.downloads", icon: "downloads" },
  { path: "/settings", label: "nav.settings", icon: "settings" },
  { path: "/sources", label: "nav.sources", icon: "sources" },
] as const satisfies readonly Place[];

const under = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** Which of the four is lit. A work or a book belongs to none of them: it is opened from all. */
export function placeOf(pathname: string): Place | undefined {
  if (pathname === "/") return PLACES[0];
  if (under(pathname, "/shelves")) return PLACES[2];
  if (under(pathname, "/me") || BEHIND_YOUR_BOOK.some(({ path }) => under(pathname, path))) return ACCOUNT_PLACE;
  return PLACES.find(({ path }) => path !== "/" && under(pathname, path));
}

/** What the browser's tab says until the page knows better (`usePageTitle`). */
export function titleOf(pathname: string): StringKey | undefined {
  return (BEHIND_YOUR_BOOK.find(({ path }) => under(pathname, path)) ?? placeOf(pathname))?.label;
}
