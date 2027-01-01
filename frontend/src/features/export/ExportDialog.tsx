import { useRef, useState } from "react";

import { api } from "@/api/client";
import type { Unit, WorkDetails } from "@/api/types";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Empty } from "@/components/Empty";
import { Select } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Choice } from "@/features/settings/Choice";
import { Waiting } from "@/features/settings/Panel";
import { FolderField } from "@/features/storage/StoragePanel";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import "./export.css";

const OUTPUTS = ["folder", "zip"] as const;
const CONFLICTS = ["skip_identical", "keep_both", "replace"] as const;
type Output = (typeof OUTPUTS)[number];
type Conflict = (typeof CONFLICTS)[number];
type Preview = { files: number; total_bytes: number; missing_units: string[] };
type Report = { copied: number; skipped: number; failed: number; errors: string[] };

/**
 * Copies the files of a work to another folder (Master §34). Two steps: what and where, then what exactly will happen.
 * Only what is downloaded is offered and nothing is ever downloaded for it (INV-21), converted or taken from the library.
 */
export function ExportDialog({ workId, trackId, onClose }: { workId: string; trackId?: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const { data, error, reload } = useResource<WorkDetails>(`/api/works/${workId}`, trackId ? { track_id: trackId } : undefined);
  const here = data?.units.filter((unit) => unit.downloaded) ?? [];
  if (data === null || here.length === 0) {
    return (
      <Dialog title={t("export.title")} wide onClose={onClose} actions={<Button onClick={onClose}>{t("export.close")}</Button>}>
        {data === null ? <Waiting error={error} retry={reload} height={320} /> : <Empty title={t("export.nothing")}>{t("export.nothing.help")}</Empty>}
      </Dialog>
    );
  }
  return <Export work={data} here={here} onClose={onClose} />;
}

function Export({ work, here, onClose }: { work: WorkDetails; here: Unit[]; onClose: () => void }) {
  const { t, tn, number, errorText } = useI18n();
  const [some, setSome] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [destination, setDestination] = useState("");
  const [output, setOutput] = useState<Output>("folder");
  const [conflict, setConflict] = useState<Conflict>("skip_identical");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An answer counts only for the choices it was asked about.
  const asked = useRef(0);

  const change = <Value,>(set: (value: Value) => void) => (value: Value) => {
    asked.current += 1;
    setBusy(false);
    setProblem(null);
    set(value);
  };
  const units = some ? here.filter((unit) => picked.has(unit.id)) : here;
  const absent = work.units.length - here.length;
  const track = work.tracks.find((each) => each.id === work.selected_track_id);
  const body = { work_id: work.work.id, language: track?.language ?? "und", source_id: track?.source_id ?? "local",
    unit_ids: units.map((unit) => unit.id), destination: destination.trim(), output, conflict };

  const send = async <Answer,>(path: string, sent: object, done: (answer: Answer) => void) => {
    if (busy) return;
    const mine = ++asked.current;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await api.post<Answer>(path, sent);
      if (asked.current === mine) done(answer);
    } catch (failure) {
      if (asked.current === mine) setProblem(errorText(failure));
    }
    if (asked.current === mine) setBusy(false);
  };
  const check = () => send("/api/export/preview", body, setPreview);
  const copy = () => send("/api/export", { ...body, missing_policy: "export_downloaded_only" }, setReport);
  const edit = () => { setPreview(null); setReport(null); setProblem(null); };
  const place = <bdi className="literal-path" dir="ltr">{body.destination}</bdi>;

  if (report !== null) {
    return (
      <Dialog title={t("export.title")} wide onClose={onClose} actions={<>
        {report.failed > 0 && <Button onClick={edit}>{t("export.change")}</Button>}
        <Button variant="primary" onClick={onClose}>{t("export.close")}</Button>
      </>}>
        <Notice kind={report.failed > 0 ? "problem" : "success"}>
          {(report.copied > 0 || report.skipped + report.failed === 0) && <p>{tn("export.copied", report.copied)}</p>}
          {report.skipped > 0 && <p>{tn("export.skipped", report.skipped)}</p>}
          {report.failed > 0 && <p>{tn("export.failed", report.failed)}</p>}
        </Notice>
        <p>{place}</p>
        {report.errors.length > 0 && <ul className="export__errors">{report.errors.map((line) => <Failure key={line} line={line} />)}</ul>}
      </Dialog>
    );
  }

  if (preview !== null) {
    return (
      <Dialog title={t("export.title")} wide onClose={onClose} actions={<>
        <Button onClick={edit} disabled={busy}>{t("export.back")}</Button>
        <Button variant="primary" busy={busy} disabled={preview.files === 0} onClick={() => void copy()}>{tn("export.run", preview.files)}</Button>
      </>}>
        <dl className="details export__review">
          <div className="details__pair"><dt>{t("export.content")}</dt><dd>{tn("export.summary", preview.files, { size: isolate(bytes(preview.total_bytes)) })}</dd></div>
          <div className="details__pair"><dt>{t("export.destination")}</dt><dd>{place}</dd></div>
          <div className="details__pair"><dt>{t("export.format")}</dt><dd>{t(`export.output.${output}`)}</dd></div>
          <div className="details__pair"><dt>{t("export.conflict")}</dt><dd>{t(`export.conflict.${conflict}`)}</dd></div>
        </dl>
        {preview.missing_units.length > 0 && <Notice kind="problem">{tn("export.damaged", preview.missing_units.length)}</Notice>}
        {problem !== null && <Notice kind="problem">{problem}</Notice>}
        {busy ? <p role="status">{t("export.running")}</p> : <p className="panel__help">{t("export.noConversion")}</p>}
      </Dialog>
    );
  }

  const pick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id); else next.delete(id);
    change(setPicked)(next);
  };
  return (
    <Dialog title={t("export.title")} wide onClose={onClose} actions={<>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" type="submit" form="export-choices" busy={busy} disabled={units.length === 0 || body.destination === ""}>{t("export.next")}</Button>
    </>}>
      <form id="export-choices" className="stack" noValidate onSubmit={(event) => { event.preventDefault(); void check(); }}>
        {here.length > 1 && (
          <Choice label={t("export.content")} value={some ? "some" : "all"} onChange={change((value: "all" | "some") => setSome(value === "some"))}
                  options={[{ value: "all", label: t("export.all", { count: number(here.length) }) }, { value: "some", label: t("export.some") }]} />
        )}
        {some && (
          <fieldset className="export__units">
            <legend className="visually-hidden">{t("export.some")}</legend>
            <div className="export__tools">
              <span role="status">{t("export.picked", { count: number(units.length) })}</span>
              <Button variant="ghost" onClick={() => change(setPicked)(new Set(units.length === here.length ? [] : here.map((unit) => unit.id)))}>{t(units.length === here.length ? "export.none" : "export.each")}</Button>
            </div>
            <div className="export__list">{here.map((unit, index) => (
              <label key={unit.id}>
                <input type="checkbox" checked={picked.has(unit.id)} onChange={(event) => pick(unit.id, event.target.checked)} />
                <span dir="auto">{unit.title ?? t("downloads.unitFallback", { number: number(index + 1) })}</span>
              </label>
            ))}</div>
          </fieldset>
        )}
        {absent > 0 && <p className="panel__help">{tn("export.absent", absent)}</p>}
        <FolderField label={t("export.destination")} value={destination} onChange={change(setDestination)} problem={problem} />
        <Choice label={t("export.format")} value={output} onChange={change(setOutput)}
                options={OUTPUTS.map((value) => ({ value, label: t(`export.output.${value}`), hint: t(`export.output.${value}Help`) }))} />
        <Select label={t("export.conflict")} value={conflict} onChange={change(setConflict)} options={CONFLICTS.map((value) => ({ value, label: t(`export.conflict.${value}`) }))} />
      </form>
    </Dialog>
  );
}

/** "/folder/Chapter 1.cbz: reason": the file by its name, and the reason in the page's language where it is a usual one. */
function Failure({ line }: { line: string }) {
  const { t } = useI18n();
  const cut = line.lastIndexOf(": ");
  // A whole archive that failed is named by the work's id, which tells nobody anything.
  const path = line.slice(0, cut), name = path.includes("/") ? path.split("/").at(-1)!.replace(/\.\w{2,4}$/, "") : null, reason = line.slice(cut + 2);
  return (
    <li>
      {name && <bdi>{name}</bdi>}
      {reason.startsWith("a different ") ? <span>{t("export.failed.different")}</span>
        : reason.startsWith("local file is missing") ? <span>{t("export.failed.gone")}</span> : <span lang="en" dir="ltr">{reason}</span>}
    </li>
  );
}
