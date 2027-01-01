import type { AccountColour, AccountIcon } from "@/components/AccountBook";
/** Shapes the API actually returns; kept close to the backend rather than re-modelled. */
/** `cover_url` is always a same-origin /api/covers path: presentation only, never identity (INV-28). */
export type Provenance = { source_id: string; listing_key: string; language: string; title: string; url: string | null;
                           cover_url?: string | null;
                           /** This listing can be kept in one tap (its source offers downloads). */
                           downloadable?: boolean };

export type ResultWork = {
  work_id: string | null;
  title: string;
  content_type: string | null;
  soft: boolean;
  availability: Record<string, number>;
  provenance: Provenance[];
  cover_url?: string | null;
  /** On the shelf of who asks, and how far they have read it. */
  on_shelf?: boolean;
  read_fraction?: number;
};

/** The chapter somebody is at: the one they have open, else the next one. Pages only for what is read in pages. */
export type Place = {
  unit_id: string;
  track_id: string;
  unit_type: string;
  number: string | null;
  title: string | null;
  volume: string | null;
  page: number | null;
  pages: number | null;
};

export type LibraryItem = {
  work_id: string;
  title: string;
  cover_url: string | null;
  fraction: number | null;
  content_type?: string | null;
  place?: Place | null;
};

/** A work with chapters that came out since this person followed it and that they have neither seen nor opened. */
export type FreshItem = {
  work_id: string;
  title: string;
  cover_url: string | null;
  content_type: string | null;
  count: number;
  newest_at: string;
};

export type HeroChoice = {
  reason: "continue_reading" | "pinned" | "cached_discovery";
  title: string;
  work_id: string | null;
  cover_url: string | null;
  description?: string | null;
  content_type?: string | null;
};

export type HomeResponse = {
  hero: HeroChoice | null;
  continue_reading: LibraryItem[];
  new_chapters: FreshItem[];
  trending: ResultWork[];
  latest: ResultWork[];
  recently_added: LibraryItem[];
};

export type ShelfEntry = {
  work_id: string;
  title: string;
  added_at: string;
  is_favorite: boolean;
  is_pinned: boolean;
  completed_at: string | null;
  releases_since_completion: number;
  cover_url?: string | null;
  last_read_at: string | null;
  read_fraction: number;
  total_bytes: number;
  content_type?: string | null;
  downloaded_units?: number;
  place?: Place | null;
  new_chapters?: number;
  newest_chapter_at?: string | null;
  tag_ids?: string[];
};

export type ShelfResponse = { view: string; entries: ShelfEntry[] };

export type Notification = {
  id: string;
  dedupe_key: string;
  notification_class: "important" | "informational";
  state: "active" | "resolved";
  seen: boolean;
  count: number;
  title: string;
  summary: string;
  actions: string[];
  payload: Record<string, unknown>;
  /** Unsolved, and this account can do something about it. */
  needs_attention?: boolean;
  /** The names behind the ids in `payload`, as they are now. */
  about?: {
    work_title: string | null; unit: { title: string | null; number: string | null } | null;
    source_name: string | null; storage_root_name: string | null;
  };
  created_at: string;
  updated_at: string;
};

export type NotificationsResponse = { notifications: Notification[]; needs_attention: number };

export type Track = {
  can_download?: boolean;
  id: string;
  source_id: string;
  language: string;
  kind: "source" | "local";
  availability: string;
  listing_title?: string | null;
  listing_key?: string | null;
  listing_id?: string | null;
  unit_count: number;
  /** The listing's page on its source, when known. */
  listing_url?: string | null;
  /** The source's display name (absent for local tracks and older servers). */
  source_name?: string | null;
  /** False when the source can neither show nor hand over the work's content (it only lists it). */
  delivers?: boolean;
};

export type Unit = {
  id: string;
  title: string | null;
  number: string | null;
  unit_type: string;
  volume: string | null;
  order: number;
  release_date: string | null;
  availability: string;
  url: string | null;
  downloaded: boolean;
  /** The latest download of this chapter, while it has no file yet. */
  download_state?: "queued" | "downloading" | "failed" | null;
  size_bytes?: number | null;
  formats: string[];
  read_state: "unread" | "partial" | "read";
  fraction: number;
  read_at: string | null;
  /** §26.19, §26.21: whether the local copy is sound, so the reader can offer repair honestly. */
  integrity: "ok" | "corrupt" | "missing_local_file" | "unknown" | "none";
  /** §26.12: new since the last acknowledged release, from Follow's own record. */
  is_new: boolean;
};

export type WorkDetails = {
  work: {
    id: string;
    title: string;
    original_title: string | null;
    creator: string | null;
    description: string | null;
    content_type: string | null;
    content_type_source: string;
    aliases: string[];
  };
  shelf: { on_shelf: boolean; favorite: boolean; pinned: boolean; completed: boolean };
  follow: {
    following: boolean;
    preferred_source_id: string | null;
    track_id: string | null;
    language: string | null;
    last_successful_at: string | null;
    /** New chapters download by themselves (ADR 0005). */
    auto_download?: boolean;
  };
  tracks: Track[];
  selected_track_id: string | null;
  units: Unit[];
  continue_unit_id: string | null;
  cover_url?: string | null;
};

/** Progressive discovery status, including successful cached responses. */
export type SearchSourceStatus =
  | { state: "pending" | "cached" }
  | { state: "done"; complete?: boolean }
  | { state: "failed"; category?: string; retry_after?: number; detail?: string };

export type SearchUpdate = {
  stage: "local" | "partial" | "complete";
  results: ResultWork[];
  source_status: Record<string, SearchSourceStatus>;
  sources_total: number;
  sources_available?: number;
  sources_done: number;
  sources_failed: number;
};

/** A person who reads here. In the code and the API it is a profile, in the interface an account. */
export type Account = {
  id: string;
  name: string;
  icon: AccountIcon;
  color: AccountColour;
  is_manager: boolean;
  /** It asks for a password. */
  is_protected: boolean;
};
export type AccountsResponse = { profiles: Account[]; current: string | null; setup_required: boolean; can_create: boolean; limit: number;
  /** An account manager has to set a password before someone else can join. */
  manager_password_required?: boolean };
