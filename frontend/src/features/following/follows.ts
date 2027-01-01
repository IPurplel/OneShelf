import type { Entry } from "@/features/shelf/choice";

/** One followed work in one language (`GET /api/follows`). */
export type Follow = {
  work_id: string;
  work_title: string;
  track_id: string;
  source_id: string;
  source_name?: string | null;
  language: string;
  state: "up_to_date" | "new_releases" | "degraded" | "catalog_suspicious" | "reconnect_required" | "checking";
  last_attempted_at: string | null;
  last_successful_at: string | null;
  unseen_releases: number;
  content_type?: string | null;
  cover_url?: string | null;
  newest_release_at?: string | null;
};

const TROUBLED: readonly Follow["state"][] = ["degraded", "catalog_suspicious", "reconnect_required"];
/** What does not work right now, even where it still has chapters nobody opened. */
export const isTroubled = (follow: Follow) => TROUBLED.includes(follow.state);

/** Works with new chapters that are followed but not on the shelf; once each, however many languages are followed. */
export function freshOffShelf(follows: readonly Follow[], shelf: readonly Entry[]): Entry[] {
  const known = new Set(shelf.map((entry) => entry.work_id));
  const found = new Map<string, Entry>();
  for (const follow of follows) {
    if (follow.unseen_releases === 0 || known.has(follow.work_id)) continue;
    const before = found.get(follow.work_id);
    const newest = [before?.newest_chapter_at, follow.newest_release_at].filter((at) => at != null).sort().at(-1) ?? null;
    found.set(follow.work_id, {
      work_id: follow.work_id, title: follow.work_title, cover_url: follow.cover_url, content_type: follow.content_type, offShelf: true,
      new_chapters: (before?.new_chapters ?? 0) + follow.unseen_releases, newest_chapter_at: newest,
      added_at: "", is_favorite: false, is_pinned: false, completed_at: null, releases_since_completion: 0, last_read_at: null, read_fraction: 0, total_bytes: 0,
    });
  }
  return [...found.values()];
}
