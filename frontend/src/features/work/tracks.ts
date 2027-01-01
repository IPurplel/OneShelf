import type { Track } from "@/api/types";
import { plainName } from "@/lib/sourceName";

/** What became of asking a source for its chapter list. */
export type CatalogAttempt = { trackId: string; status: string; reason: string | null };

/** Its source no longer has it: what was saved here stays, and nothing new can come. */
export const archivedTrack = (track: Track | null) => track?.kind === "source"
  && track.listing_id === null && track.availability === "unavailable";

/** The source as people know it, never its internal id when the name is known. */
export const sourceLabel = (track: Track) => track.source_name ? plainName(track.source_name) : track.source_id.replace(/^oneshelf\./, "");

/** A source that only lists and describes a work (no reading, no files) has nothing to open or download. */
export const listingOnly = (track: Track | null) => track?.kind === "source" && track.delivers === false;

/** Whether this track's chapters can be fetched and kept: a source track that still delivers files. */
export const downloadable = (track: Track | null) => track !== null && track.kind !== "local" && !archivedTrack(track)
  && !listingOnly(track) && track.can_download !== false;
