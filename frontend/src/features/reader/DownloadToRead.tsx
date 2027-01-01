import { useState } from "react";

import { api } from "@/api/client";
import { useLive } from "@/app/live";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Notice } from "@/components/Notice";
import { useI18n } from "@/i18n/i18n";
import { workLink } from "./links";
import { ReaderSays } from "./ReaderWaiting";

export type DownloadState = { state: string | null; error: string | null };

const ACTIVE = new Set(["QUEUED", "PREPARING", "DOWNLOADING", "VERIFYING", "PACKAGING", "COMMITTING", "RECOVERING",
                        "RETRY_WAIT", "WAITING_FOR_RATE_LIMIT", "WAITING_FOR_SESSION", "PAUSED"]);
const LIVE = ["download.job", "download.batch"] as const;

/**
 * A book whose source offers only its file (no `reader` recipe) is read once it is downloaded — never by
 * asking the source for pages it does not have. Nothing downloads until the reader asks (Master §19);
 * when the file arrives the route reloads its context and opens the Book Reader.
 */
export function DownloadToRead({ title, unitId, workId, trackId, download, onChange }: {
  title: string; unitId: string; workId: string; trackId: string; download: DownloadState; onChange: () => void;
}) {
  const { t, errorText } = useI18n();
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useLive(LIVE, onChange);

  const start = async () => {
    setStarting(true);
    setProblem(null);
    try {
      await api.post("/api/downloads", { unit_ids: [unitId] });
      onChange();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setStarting(false);
    }
  };

  const active = download.state !== null && ACTIVE.has(download.state);
  const failed = download.state === "FAILED";
  const back = workLink(workId, trackId);
  return (
    <ReaderSays title={title} back={back}>
      {failed && !starting && <Notice kind="problem" title={t("reader.download.failed")} />}
      {problem !== null && <Notice kind="problem" title={problem} />}
      <Empty title={t("reader.download.title")} action={<>
        {active
          ? <p className="reader__coming" role="status">{t("reader.download.inProgress")}</p>
          : <Button variant="primary" large icon="downloads" busy={starting} onClick={() => void start()}>
              {t(failed ? "reader.download.retry" : "reader.download.action")}
            </Button>}
        <LinkButton variant="ghost" to={back}>{t("reader.backToWork")}</LinkButton>
      </>}>{t("reader.download.body")}</Empty>
    </ReaderSays>
  );
}
