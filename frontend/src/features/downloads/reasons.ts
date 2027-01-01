import type { StringKey } from "@/i18n/strings";

const ERRORS: Record<string, StringKey> = {
  auth_failure: "downloads.error.auth", rate_limit: "downloads.error.rate",
  transport: "downloads.error.transport", storage_error: "downloads.error.storage",
  storage_full: "downloads.error.storage", storage_unavailable: "downloads.error.storage",
  access_refused: "downloads.error.refused",
  blocked: "downloads.error.blocked", media_invalid: "downloads.error.media",
  parser_failure: "downloads.error.source", selector_missing: "downloads.error.source",
  not_found: "downloads.error.source", unexpected_response: "downloads.error.source",
  resource_missing: "downloads.error.source", source_unlinked: "downloads.error.source",
};

/** What went wrong, and what to do about it, in one sentence. */
export const reasonFor = (category?: string | null): StringKey => ERRORS[category ?? ""] ?? "downloads.error.other";
