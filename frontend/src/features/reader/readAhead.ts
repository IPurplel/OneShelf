import { api } from "@/api/client";

/**
 * Ask the server to have the pages from here on ready (§26.18). It fetches them from the source itself, in the
 * background and into its own cache, and carries on into the next chapter. Best effort: reading never waits for
 * the answer. Without a page it starts where reading would resume.
 */
export function readAhead(unitId: string, options: { page?: number; limit?: number } = {}): void {
  void api.post(`/api/reader/units/${unitId}/read-ahead`, options).catch(() => {});
}
