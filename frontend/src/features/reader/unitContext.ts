import type { Unit, WorkDetails } from "@/api/types";
import type { DownloadState } from "./DownloadToRead";

/** What a unit is, as `GET /reader/units/{id}/context` answers it. */
export type UnitContext = { work_id: string; track_id: string; formats: string[];
                            kind?: "images" | "text" | "download" | "external"; download?: DownloadState; url?: string | null };

/** What one unit's context says about its whole track: `online` once a unit without a file was seen to open. */
export type TrackKind = { text: boolean; online: boolean };

/** What a context teaches about every unit of its track, or null when it says something about that unit only. */
export function trackKind(context: UnitContext, known?: TrackKind): TrackKind | null {
  if (context.kind === "text" && !context.formats.includes("text")) return { text: true, online: true };
  if (context.kind === "images") return { text: false, online: context.formats.length === 0 || known?.online === true };
  return null;
}

/**
 * The context of a chapter, worked out from its Work and from a chapter of the same track opened before it, so
 * that going on to the next one asks nothing first. Null when it cannot be told: then the library is asked.
 */
export function knownContext(details: WorkDetails, trackId: string, unitId: string, known?: TrackKind): UnitContext | null {
  const unit = details.selected_track_id === trackId ? details.units.find((candidate) => candidate.id === unitId) : undefined;
  if (unit === undefined) return null;
  const base = { work_id: details.work.id, track_id: trackId, formats: unit.formats };
  if (unit.formats.length === 0) return known?.online ? { ...base, kind: known.text ? "text" : "images" } : null;
  if (unit.formats.includes("text")) return { ...base, kind: "text" };
  if (known !== undefined) return { ...base, kind: known.text ? "text" : "images" };
  return unit.formats.some((format) => format === "epub" || format === "pdf") ? { ...base, kind: "images" } : null;
}

/** Whether a unit may have page images to get ready: not a book file, and not a chapter that is only listed. */
export function mayHavePages(details: WorkDetails, unit: Unit): boolean {
  const formats = unit.formats ?? [];
  if (formats.length > 0) return formats.includes("cbz") && !formats.includes("epub") && !formats.includes("pdf");
  const track = details.tracks.find((candidate) => candidate.id === details.selected_track_id);
  return track?.kind === "source" && track.delivers !== false && track.availability !== "unavailable"
    && unit.availability !== "unavailable";
}
