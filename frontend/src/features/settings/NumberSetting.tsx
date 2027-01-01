import { useId, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { useI18n } from "@/i18n/i18n";

/** A number that is kept when the field is left. Until that has worked, what was written stays and says it is not saved. */
export function NumberSetting({ label, unit, value, min, max, disabled = false, onSave }: {
  label: string; unit?: string; value: number; min: number; max: number; disabled?: boolean;
  onSave: (value: number) => void | Promise<void>;
}) {
  const { t, errorText } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  const save = async () => {
    if (draft === null || pending.current || disabled) return;
    const number = Number(draft);
    setProblem(null);
    setRetryable(false);
    if (draft.trim() === "" || !Number.isInteger(number) || number < min || number > max) {
      setProblem(t("settings.numberInvalid", { min, max }));
      return;
    }
    if (number === value) { setDraft(null); return; }
    pending.current = true;
    setSaving(true);
    try {
      await onSave(number);
      setDraft(null);
    } catch (error) {
      setProblem(t("settings.notSaved", { message: errorText(error) }));
      setRetryable(true);
    }
    pending.current = false;
    setSaving(false);
  };

  return (
    <div className="number">
      <label className="number__label" htmlFor={id}>{label}</label>
      <span className="number__box">
        <input id={id} type="number" inputMode="numeric" className="field" min={min} max={max} step={1}
               value={draft ?? value} disabled={disabled || saving} aria-busy={saving || undefined}
               aria-invalid={problem !== null || undefined} aria-describedby={problem ? `${id}-problem` : undefined}
               onChange={(event) => { setDraft(event.target.value); setProblem(null); setRetryable(false); }}
               onKeyDown={(event) => { if (event.key === "Enter") void save(); }} onBlur={() => void save()} />
        {unit && <span className="number__unit">{unit}</span>}
      </span>
      {problem && <p className="formfield__problem number__problem" id={`${id}-problem`} role="alert">{problem}</p>}
      {retryable && <Button className="number__problem" disabled={disabled || saving} onClick={() => void save()}>{t("offline.retry")}</Button>}
    </div>
  );
}
