import { useEffect, useRef, useState } from "react";

import { ApiError, api, apiFetch } from "@/api/client";
import { Button, LinkButton } from "@/components/Button";
import { TextField } from "@/components/Field";
import { FilePicker } from "@/components/FilePicker";
import { Notice } from "@/components/Notice";
import { Skeleton } from "@/components/Skeleton";
import { languageLabel } from "@/features/search/scopes";
import { Choice } from "@/features/settings/Choice";
import { Panel } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";

type Review = {
  upload_id: string; format: string; suggested_title: string; language: string | null; page_count: number | null; warnings: string[];
  suggestions: { work_id: string; title: string; confident: boolean }[];
};

/**
 * A file of one's own. It is looked at before anything is written, and where it belongs is asked, never decided. It is
 * copied: the file that was picked stays where it is.
 */
export function ImportPanel() {
  const { t, tn, language, errorText } = useI18n();
  const [review, setReview] = useState<Review | null>(null);
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("new");
  const [untitled, setUntitled] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const generation = useRef(0);
  const submitting = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => () => { generation.current++; }, []);

  const choose = async (file: File) => {
    if (submitting.current) return;
    const mine = ++generation.current;
    setReview(null);
    setReviewing(true);
    setProblem(null);
    setDone(null);
    setUntitled(false);
    try {
      const response = await apiFetch(`/api/import/uploads?filename=${encodeURIComponent(file.name)}`, {
        method: "POST", credentials: "same-origin", body: file, headers: { "Content-Type": "application/octet-stream" },
      });
      const answer = await response.json();
      if (!response.ok) throw new ApiError(response.status, answer?.error?.code ?? "IMPORT_REJECTED", answer?.error?.message ?? t("state.offline"));
      if (mine !== generation.current) return;
      const reviewed = answer as Review;
      setReview(reviewed);
      setTitle(reviewed.suggested_title);
      setTarget(reviewed.suggestions.find((each) => each.confident)?.work_id ?? "new");
    } catch (failure) {
      if (mine === generation.current) setProblem(errorText(failure));
    }
    if (mine === generation.current) setReviewing(false);
  };

  const add = async () => {
    if (review === null || submitting.current) return;
    if (target === "new" && title.trim() === "") {
      setUntitled(true);
      form.current?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
    submitting.current = true;
    setImporting(true);
    setProblem(null);
    try {
      const { work_id } = await api.post<{ work_id: string }>("/api/import", {
        upload_id: review.upload_id, mode: "copy", language: review.language ?? undefined,
        ...(target === "new" ? { title: title.trim() } : { work_id: target }),
      });
      setReview(null);
      setDone(work_id);
      setPickerKey((key) => key + 1);
    } catch (failure) {
      setProblem(errorText(failure));
    }
    submitting.current = false;
    setImporting(false);
  };

  return (
    <Panel id="import" title={t("import.title")} help={t("import.help")}>
      <FilePicker key={pickerKey} label={t("import.choose")} accept=".cbz,.pdf,.epub" disabled={importing} onChoose={(file) => void choose(file)} />
      {problem && <Notice kind="problem">{problem}</Notice>}
      {reviewing && <Skeleton count={2} />}
      {done && <Notice kind="success" action={<LinkButton to={`/works/${encodeURIComponent(done)}`}>{t("import.openWork")}</LinkButton>}>{t("import.done")}</Notice>}
      {review && (
        <form ref={form} className="stack" noValidate onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <p className="import__facts">
            <span>{review.format.toUpperCase()}</span>
            {review.page_count !== null && <span>{tn("import.pages", review.page_count)}</span>}
            {review.language && <span>{languageLabel(review.language, language)}</span>}
          </p>
          {review.warnings.map((warning) => <Notice key={warning}>{warning}</Notice>)}
          {review.suggestions.length > 0 && <Choice label={t("import.where")} value={target} onChange={setTarget} options={[
            ...review.suggestions.map((each) => ({ value: each.work_id, label: each.title, hint: t("import.addTo") })),
            { value: "new", label: t("import.newWork"), hint: t("import.newWork.hint") }]} />}
          {target === "new" && <TextField label={t("import.titleField")} problem={untitled && title.trim() === "" ? t("import.titleRequired") : null} value={title} onChange={setTitle} />}
          <div className="panel__actions"><Button type="submit" variant="primary" busy={importing}>{t("import.action")}</Button></div>
        </form>
      )}
    </Panel>
  );
}
