import { useEffect } from "react";

import { api } from "@/api/client";
import type { WorkDetails } from "@/api/types";

/**
 * Opening a followed work, or one of its chapters, is what makes its new chapters stop being new on Home and the
 * shelf (§20). Said once for each opening. When it does not arrive they stay new until the next time, so nobody is told.
 */
export function useSeen(data: WorkDetails | null): void {
  const workId = data?.work.id ?? null;
  const language = data?.follow.following ? data.follow.language : null;
  useEffect(() => {
    if (workId === null || language === null) return;
    api.post(`/api/follows/${workId}/seen?${new URLSearchParams({ language })}`).catch(() => {});
  }, [workId, language]);
}
