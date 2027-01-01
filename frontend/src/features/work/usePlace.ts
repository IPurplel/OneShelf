import { useEffect, useState } from "react";

import { api } from "@/api/client";
import type { Unit } from "@/api/types";
import { chapters } from "@/features/reader/chapterMemory";
import type { ProgressState } from "@/features/reader/useProgress";

export type Place = { page: number; pages: number };

/** A position is kept as the page and the share read so far, which together say how many pages there are. */
export function placeOf(state: ProgressState | null): Place | null {
  const page = (state?.locator as { page?: unknown } | null | undefined)?.page;
  if (typeof page !== "number" || page < 1 || !state?.fraction) return null;
  return { page, pages: Math.max(page, Math.round(page / state.fraction)) };
}

/**
 * The page someone stopped at, which the chapter list itself does not carry. It is asked for the one chapter that is
 * open, from the library alone. `undefined` while that is not known yet; null when there is no page to name.
 */
export function usePlace(unit: Unit | undefined): Place | null | undefined {
  const unitId = unit?.read_state === "partial" ? unit.id : null;
  const at = unit?.read_at ?? null;
  const [known, setKnown] = useState<{ unitId: string; at: string | null; place: Place | null } | null>(null);
  useEffect(() => {
    if (unitId === null) return;
    let live = true;
    const settle = (place: Place | null) => { if (live) setKnown({ unitId, at, place }); };
    // Just back from the reader, its own memory is newer than anything saved.
    const held = placeOf(chapters.progress(unitId));
    if (held !== null) settle(held);
    else api.get<ProgressState>(`/api/reader/units/${unitId}/progress`).then((state) => settle(placeOf(state)), () => settle(null));
    return () => { live = false; };
  }, [unitId, at]);
  if (unitId === null) return null;
  return known?.unitId === unitId ? known.place : undefined;
}
