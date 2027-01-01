import { useId } from "react";

/** A setting that changes the moment it is switched. Its one line says what it does, not that it is a setting. */
export function Switch({ label, hint, on, onChange, disabled = false }: {
  label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <label className="switch">
      <span className="switch__text">
        <span className="switch__label" id={`${id}-label`}>{label}</span>
        {hint && <span className="switch__hint" id={`${id}-hint`}>{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch__input" checked={on} disabled={disabled}
             aria-labelledby={`${id}-label`} aria-describedby={hint ? `${id}-hint` : undefined}
             onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}
