import { useLayoutEffect } from "react";

import { useI18n } from "@/i18n/i18n";

/** The page's own words win over the place it is in, whichever of the two is drawn first. */
let own: string | undefined, place: string | undefined, brand = "OneShelf";
const write = () => {
  const words = own ?? place;
  document.title = words ? `${words} | ${brand}` : brand;
};

/** What this page is about, for the browser's tab, its history and a screen reader: a work's title, say. */
export function usePageTitle(title: string | null | undefined): void {
  useLayoutEffect(() => {
    if (!title) return;
    own = title;
    write();
    return () => { own = undefined; write(); };
  }, [title]);
}

/** Only for the frame around the pages. */
export function usePlaceTitle(title: string | undefined): void {
  const { t } = useI18n();
  const name = t("app.name");
  useLayoutEffect(() => { place = title; brand = name; write(); }, [title, name]);
}
