import { ApiError, api } from "@/api/client";
import { personal } from "@/lib/storage";
import type { ProgressState } from "./useProgress";

/**
 * Places that could not be saved because OneShelf could not be reached: a chapter finished on the way home. They wait on
 * this device, under the name of who read, until it answers again, also when the page has been closed in between.
 */
type Place = { fraction: number; locator: unknown; /** What it was read against; null when that was never known. */ revision: number | null };
const PREFIX = "unsaved.";
/** Chapters on the screen look after their own places, also after one that was kept before they were opened. */
const open = new Map<string, number>();

export function opened(unitId: string): () => void {
  open.set(unitId, (open.get(unitId) ?? 0) + 1);
  return () => {
    const left = (open.get(unitId) ?? 1) - 1;
    if (left > 0) open.set(unitId, left); else open.delete(unitId);
  };
}
export const keepUnsaved = (unitId: string, place: Place) => personal.set(PREFIX + unitId, JSON.stringify(place));
export function unsaved(unitId: string): Place | null {
  try { return JSON.parse(personal.get(PREFIX + unitId) ?? "null") as Place | null; } catch { return null; }
}
/** Somebody may have read on with another device since: then only what is further on counts, nobody is sent back. */
export const stillCounts = (place: Place, there: Pick<ProgressState, "revision" | "fraction">) =>
  there.revision === place.revision || (there.fraction ?? 0) < place.fraction;
export const forgetUnsaved = (unitId: string) => personal.remove(PREFIX + unitId);
/** Nobody was there to answer; anything OneShelf itself said no to will not become a yes by waiting. */
export const unheard = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

async function send(unitId: string): Promise<void> {
  const path = `/api/reader/units/${unitId}/progress`;
  const place = unsaved(unitId);
  if (place === null) return;
  const there = await api.get<ProgressState>(path);
  if (stillCounts(place, there)) {
    await api.post(path, { fraction: place.fraction, locator: place.locator, revision: there.revision });
  }
}

let sending = false;
export async function sendUnsaved(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    for (const name of personal.names(PREFIX)) {
      const unitId = name.slice(PREFIX.length);
      if (open.has(unitId)) continue;
      try {
        await send(unitId);
      } catch (error) {
        if (unheard(error)) return;      // away again: the rest waits too
      }
      forgetUnsaved(unitId);
    }
  } finally {
    sending = false;
  }
}
