import { useState } from "react";

import { api } from "@/api/client";
import { Button } from "@/components/Button";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { capabilityLabel } from "@/i18n/sourceLabels";
import "./generator.css";

type Diagnosis = { broken: string[]; details: Record<string, string>; healthy: boolean };
type Change = { capability: string; field_name: string; before: string; after: string };
type Repair = { path: string; validated: boolean; changes: Change[]; notes: string[] };

/**
 * A site that changed its pages can be read again with new selectors. Every change is shown, and only a repaired
 * package that passed its own tests can take the place of the one in use.
 */
export function RepairSource({ id, name, onRepaired }: { id: string; name: string; onRepaired: () => void }) {
  const { t, errorText } = useI18n();
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const [repair, setRepair] = useState<Repair | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const attempt = async <T,>(request: Promise<T>, then: (answer: T) => void) => {
    setProblem(null);
    setBusy(true);
    try { then(await request); } catch (failure) { setProblem(errorText(failure)); }
    setBusy(false);
  };
  const check = () => attempt(api.post<Diagnosis>(`/api/generator/repair/${id}/diagnose`), (answer) => { setDiagnosis(answer); setRepair(null); });
  const propose = () => attempt(api.post<Repair>(`/api/generator/repair/${id}`), setRepair);
  const activate = (path: string) => attempt(api.post(`/api/generator/repair/${id}/activate`, { approved_permissions: [], path }), () => {
    toast.success(t("repair.done", { name }));
    setDiagnosis(null);
    setRepair(null);
    onRepaired();
  });

  return (
    <>
      <p>{t("repair.help")}</p>
      {problem !== null && <Notice kind="problem">{problem}</Notice>}
      {diagnosis?.healthy && <p role="status">{t("repair.healthy")}</p>}
      {diagnosis && !diagnosis.healthy && (
        <div role="status"><ul className="make__reasons">
          {Object.entries(diagnosis.details).map(([capability, detail]) => <li key={capability}><strong>{capabilityLabel(capability, t)}</strong> <bdi>{detail}</bdi></li>)}
        </ul></div>
      )}
      {repair && (
        <>
          <h3>{t("repair.changes")}</h3>
          <ul className="make__changes">
            {repair.changes.map((change) => (
              <li key={`${change.capability}.${change.field_name}`}>
                <span>{capabilityLabel(change.capability, t)}: <code dir="ltr">{change.field_name}</code></span>
                <span><span className="make__side">{t("repair.before")}</span> <code dir="ltr">{change.before}</code></span>
                <span><span className="make__side">{t("repair.after")}</span> <code dir="ltr">{change.after}</code></span>
              </li>
            ))}
          </ul>
          {repair.notes.map((note) => <p key={note}><bdi>{note}</bdi></p>)}
          {!repair.validated && <Notice kind="problem">{t("repair.notValidated")}</Notice>}
        </>
      )}
      <div className="panel__actions">
        {repair?.validated ? <Button variant="primary" busy={busy} onClick={() => void activate(repair.path)}>{t("repair.activate")}</Button>
          : diagnosis && !diagnosis.healthy && !repair ? <Button variant="primary" busy={busy} onClick={() => void propose()}>{t("repair.propose")}</Button> : null}
        <Button busy={busy && diagnosis === null} onClick={() => void check()}>{t(diagnosis ? "repair.checkAgain" : "repair.check")}</Button>
      </div>
    </>
  );
}
