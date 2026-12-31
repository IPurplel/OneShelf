import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { apiErrorText } from "@/i18n/apiErrors";
import { useI18n } from "@/i18n/i18n";
import { chapters, type Page } from "./chapterMemory";

/** A chapter's page list: the one that is held at once, asked for when there is none or it is old. */
export function useChapterPages(unitId: string): { pages: Page[] | null; error: string | null; reload: () => void } {
  const { language, t } = useI18n();
  useSyncExternalStore(chapters.subscribe, chapters.snapshot);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ unitId: string; error: string } | null>(null);

  useEffect(() => {
    if (chapters.pagesFresh(unitId)) return;
    let live = true;
    setFailure(null);
    chapters.loadPages(unitId).catch((error: unknown) => {
      if (live) setFailure({ unitId, error: apiErrorText(error, language, t) });
    });
    return () => { live = false; };
  }, [unitId, attempt, language]);                              // eslint-disable-line react-hooks/exhaustive-deps

  const pages = chapters.pages(unitId);
  // An old list that could not be asked for again still opens the chapter; its pages say if they are gone.
  return { pages, error: pages === null && failure?.unitId === unitId ? failure.error : null,
           reload: useCallback(() => setAttempt((n) => n + 1), []) };
}
