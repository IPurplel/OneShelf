import { useId } from "react";

/** Exactly one of a few, chosen at once: side by side when a word says it all, one under the other when each needs a line. */
export function Choice<Value extends string>({ label, options, value, onChange, disabled = false }: {
  label: string; options: readonly { value: Value; label: string; hint?: string; lang?: string }[]; value: Value;
  onChange: (value: Value) => void; disabled?: boolean;
}) {
  const name = useId();
  const stacked = options.some((option) => option.hint);
  return (
    <fieldset className="choice" role="radiogroup" aria-label={label} disabled={disabled}>
      <legend>{label}</legend>
      <div className={stacked ? "choice__list" : "choice__row"}>
        {options.map((option) => (
          <label key={option.value}>
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            <span lang={option.lang}>{option.label}{option.hint && <span className="choice__hint">{option.hint}</span>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
