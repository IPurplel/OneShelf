import { ApiError, api } from "@/api/client";

type ReadAhead = { page?: number; limit?: number;
                   /** How many first pages of the next chapter to have early, before the far end of this one. */ next_pages?: number };

/** An older server that will not take `next_pages` says so once; from then on it is asked without. */
let takesNextPages = true;

/**
 * Ask the server to have the pages from here on ready (§26.18). It fetches them from the source itself, in the
 * background and into its own cache, and carries on into the next chapter. Best effort: reading never waits for
 * the answer. Without a page it starts where reading would resume.
 */
export function readAhead(unitId: string, options: ReadAhead = {}): void {
  const path = `/api/reader/units/${unitId}/read-ahead`;
  const { next_pages: nextPages, ...known } = options;
  if (nextPages === undefined || !takesNextPages) {
    void api.post(path, known).catch(() => {});
    return;
  }
  void api.post(path, options).catch((error: unknown) => {
    if (!(error instanceof ApiError) || (error.status !== 422 && error.status !== 400)) return;
    takesNextPages = false;
    void api.post(path, known).catch(() => {});
  });
}
