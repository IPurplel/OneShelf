import { useEffect, useState } from "react";

import { api } from "@/api/client";
import type { Unit } from "@/api/types";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";

/** A download batch accepts at most this many unit IDs; a longer catalogue is queued in several batches. */
const BATCH_UNITS = 2000;
const NOTHING: ReadonlySet<string> = new Set();

export type BulkDownload = {
  /** Chapters that can be fetched: neither downloaded, nor on their way, nor asked for in this visit. */
  eligible: Unit[];
  /** Asked for in this visit, and not in the library's own answer yet. */
  requested: ReadonlySet<string>;
  queueing: boolean;
  queue: (units: readonly Unit[]) => Promise<void>;
};

const waiting = (unit: Unit) => unit.download_state === "queued" || unit.download_state === "downloading";

/** Downloads of one track of a Work: what was asked for answers at once, wherever on the page it was asked. */
export function useBulkDownload(units: readonly Unit[]): BulkDownload {
  const { tn, errorText } = useI18n();
  const [queueing, setQueueing] = useState(false);
  const [requested, setRequested] = useState<ReadonlySet<string>>(NOTHING);
  // The library's next answer knows what was asked for, and what became of it.
  useEffect(() => { setRequested(NOTHING); }, [units]);
  const eligible = units.filter((unit) => unit.availability !== "unavailable" && !unit.downloaded && !waiting(unit) && !requested.has(unit.id));

  const queue = async (wanted: readonly Unit[]) => {
    const ids = wanted.map((unit) => unit.id);
    if (ids.length === 0) return;
    setQueueing(true);
    setRequested((known) => new Set([...known, ...ids]));
    let done = 0;
    try {
      for (; done < ids.length; done += BATCH_UNITS) await api.post("/api/downloads", { unit_ids: ids.slice(done, done + BATCH_UNITS) });
      // One chapter says so in its own row; many are not all in sight.
      if (ids.length > 1) toast.success(tn("work.downloadRequested", ids.length));
    } catch (error) {
      const refused = new Set(ids.slice(done));
      setRequested((known) => new Set([...known].filter((id) => !refused.has(id))));
      toast.error(errorText(error));
    } finally {
      setQueueing(false);
    }
  };

  return { eligible, requested, queueing, queue };
}
