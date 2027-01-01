import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { answerOf, api, apiFetch } from "@/api/client";
import { FilePicker } from "@/components/FilePicker";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { Panel } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";
import { PackageReview } from "./PackageReview";
import { plainName } from "@/lib/sourceName";

type Review = {
  upload_id: string; name: string; version: string; description: string | null; publisher: string | null;
  capabilities: string[]; permissions: string[]; tests: { passed: boolean; cases: number; failures: string[] };
};

/** A source somebody has as a file. It is read and tested before it is shown, and nothing is added until the last button. */
export function InstallPanel() {
  const { t, errorText } = useI18n();
  const navigate = useNavigate();
  const [review, setReview] = useState<Review | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = async (file: File) => {
    setProblem(null);
    setBusy(true);
    try {
      const response = await apiFetch("/api/sources/uploads", {
        method: "POST", credentials: "same-origin", body: file, headers: { "Content-Type": "application/octet-stream" },
      });
      const answer = await answerOf<Review>(response);
      setReview(answer);
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
  };
  const install = async ({ upload_id, name, permissions }: Review) => {
    setProblem(null);
    setBusy(true);
    try {
      await api.post("/api/sources/install", { upload_id, approved_permissions: permissions });
      toast.success(t("package.added", { name: plainName(name) }), { label: t("sources.show"), onSelect: () => navigate("/sources") });
      setReview(null);
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
  };

  return (
    <Panel title={t("add.file.title")} help={t("add.file.help")}>
      {problem !== null && review === null && <Notice kind="problem">{problem}</Notice>}
      <FilePicker label={t("add.file.choose")} accept=".osp" disabled={busy} onChoose={(file) => void choose(file)} />
      {busy && review === null && <p role="status">{t("package.testing")}</p>}
      {review !== null && (
        <PackageReview name={plainName(review.name)} found={{ ...review, ...review.tests }} problem={problem} busy={busy} action={t("package.add")}
                       onInstall={() => void install(review)} onClose={() => { setReview(null); setProblem(null); }} />
      )}
    </Panel>
  );
}
