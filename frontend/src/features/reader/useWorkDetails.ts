import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { api } from "@/api/client";
import type { WorkDetails } from "@/api/types";
import { useLive } from "@/app/live";
import { apiErrorText } from "@/i18n/apiErrors";
import { useI18n } from "@/i18n/i18n";
import { chapters, FRESH_MS } from "./chapterMemory";

/**
 * A Work as the reader needs it, asked for once and kept from chapter to chapter.
 *
 * What is held is shown at once. It is asked for again, behind the page, once it is old, once the library said
 * something changed, and always before a chapter it does not list is called missing (`settled`).
 */
export function useWorkDetails(workId: string | null, trackId: string | null, unitId: string) {
  const { language, t } = useI18n();
  useSyncExternalStore(chapters.subscribe, chapters.snapshot);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ asked: string; error: string | null } | null>(null);
  const asked = `${workId}:${trackId}:${unitId}`;

  useEffect(() => {
    if (workId === null || trackId === null) return;
    const held = chapters.details(workId, trackId);
    if (held !== null && Date.now() - held.at < FRESH_MS && held.data.units.some((unit) => unit.id === unitId)) return;
    let live = true;
    setAnswer(null);
    api.get<WorkDetails>(`/api/works/${workId}`, { track_id: trackId }).then((data) => {
      chapters.rememberDetails(workId, trackId, data);
      if (live) setAnswer({ asked, error: null });
    }).catch((error: unknown) => {
      if (live) setAnswer({ asked, error: apiErrorText(error, language, t) });
    });
    return () => { live = false; };
  }, [workId, trackId, unitId, attempt, language]);             // eslint-disable-line react-hooks/exhaustive-deps

  useLive(["download.job", "shelf.changed", "work.changed"], () => chapters.detailsChanged());

  const reload = useCallback(() => {
    chapters.detailsChanged();
    setAttempt((n) => n + 1);
  }, []);
  const settled = answer?.asked === asked;
  return { data: chapters.details(workId, trackId)?.data ?? null, error: settled ? answer.error : null, settled, reload };
}
