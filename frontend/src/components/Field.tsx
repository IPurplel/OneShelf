import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode, type Ref } from "react";

import { useI18n } from "@/i18n/i18n";
import { IconButton } from "./Button";
import { Icon } from "./Icon";

type Words = {
  label: string;
  /** One line under the field, for what cannot be guessed. */
  hint?: ReactNode;
  /** What is wrong with what was written, and how to put it right. Read out when it appears. */
  problem?: string | null;
};
type Wiring = { id: string; "aria-describedby": string | undefined; "aria-invalid": true | undefined };

/** The name above, the field, then its hint or its problem. For a control that is not one of those below. */
export function Field({ label, hint, problem, children }: Words & { children: (wiring: Wiring) => ReactNode }) {
  const id = useId();
  const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="formfield">
      <label className="formfield__label" htmlFor={id}>{label}</label>
      {children({ id, "aria-describedby": described, "aria-invalid": problem ? true : undefined })}
      {problem && <p className="formfield__problem" id={`${id}-problem`} role="alert">{problem}</p>}
      {hint && <p className="formfield__hint" id={`${id}-hint`}>{hint}</p>}
    </div>
  );
}

type Input = Omit<ComponentProps<"input">, "onChange" | "value" | "className"> & { value: string; onChange: (value: string) => void };

/** Where writing starts; marked as well, for the dialog or sheet it may stand in (ModalSurface). */
const startsHere = (autoFocus?: boolean) => ({ autoFocus, "data-autofocus": autoFocus || undefined });

/**
 * What the browser will not send, said under the field in the language of the page. The browser's own bubble speaks the
 * browser's language. The field one has to go to first gets the focus, as the browser would have done.
 */
function useRefusal(onChange: (value: string) => void) {
  const { t } = useI18n();
  const [refusal, setRefusal] = useState<string | null>(null);
  return {
    refusal,
    wires: {
      onInvalid: (event: FormEvent<HTMLInputElement>) => {
        event.preventDefault();
        const field = event.currentTarget;
        setRefusal(t(field.validity.tooShort ? "field.tooShort" : "field.empty"));
        if ([...field.form?.elements ?? []].find((each) => !(each as HTMLInputElement).validity.valid) === field) field.focus();
      },
      onChange: (event: FormEvent<HTMLInputElement>) => {
        setRefusal(null);
        onChange(event.currentTarget.value);
      },
    },
  };
}

export function TextField({ label, hint, problem, onChange, autoFocus, ...rest }: Words & Input) {
  const { refusal, wires } = useRefusal(onChange);
  return (
    <Field label={label} hint={hint} problem={refusal ?? problem}>
      {(wiring) => <input type="text" dir="auto" placeholder=" " {...rest} {...wiring} {...startsHere(autoFocus)} className="field" {...wires} />}
    </Field>
  );
}

/**
 * A password can always be looked at while it is typed. Say which one it is: `new-password` or `current-password`.
 * One that was refused is selected: it cannot be seen, so the next try has to take its place and not stand behind it.
 */
export function PasswordField({ label, hint, problem, onChange, autoComplete, autoFocus, ...rest }: Words & Input & {
  autoComplete: "new-password" | "current-password";
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { refusal, wires } = useRefusal(onChange);
  useEffect(() => {
    if (!problem) return;
    input.current?.focus();
    input.current?.select();
  }, [problem]);
  return (
    <Field label={label} hint={hint} problem={refusal ?? problem}>
      {(wiring) => (
        <span className="formfield__box formfield__box--end">
          <input {...rest} {...wiring} {...startsHere(autoFocus)} ref={input} type={shown ? "text" : "password"} className="field" autoComplete={autoComplete}
                 autoCapitalize="none" autoCorrect="off" spellCheck={false} {...wires} />
          <IconButton icon={shown ? "eyeOff" : "eye"} label={t(shown ? "field.hidePassword" : "field.showPassword")}
                      onClick={() => setShown(!shown)} />
        </span>
      )}
    </Field>
  );
}

/** A search field carries its name inside it, and a way to empty it. The one on a page answers the `/` key. */
export function SearchField({ label, value, onChange, answersSlash = false, large = false, inputRef, ...rest }: {
  label: string; answersSlash?: boolean; large?: boolean; inputRef?: Ref<HTMLInputElement>;
} & Input) {
  const { t } = useI18n();
  const box = useRef<HTMLSpanElement>(null);
  return (
    <span ref={box} className="formfield__box formfield__box--start formfield__box--end">
      <Icon name="search" size={20} />
      <input placeholder={label} enterKeyHint="search" autoComplete="off" dir="auto" {...rest} ref={inputRef} type="search"
             className={large ? "field field--large" : "field"} aria-label={label} value={value} data-search={answersSlash ? "" : undefined}
             onChange={(event) => onChange(event.target.value)} />
      {value !== "" && <IconButton icon="close" size={18} label={t("field.clear")} onClick={() => {
        onChange("");
        box.current?.querySelector("input")?.focus();
      }} />}
    </span>
  );
}

export type Option<Value extends string = string> = { value: Value; label: string };

/** One of several, when they would not fit as tabs. The phone shows its own list. */
export function Select<Value extends string>({ label, hint, problem, options, value, onChange, hideLabel = false, ...rest }: Words & {
  options: readonly Option<Value>[]; value: Value; onChange: (value: Value) => void;
  /** The name is still read out; for a control whose value says what it is. */
  hideLabel?: boolean;
} & Omit<ComponentProps<"select">, "onChange" | "value" | "className" | "children">) {
  const choices = options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>);
  if (hideLabel) {
    return <select {...rest} className="field" aria-label={label} value={value} onChange={(event) => onChange(event.target.value as Value)}>{choices}</select>;
  }
  return (
    <Field label={label} hint={hint} problem={problem}>
      {(wiring) => <select {...rest} {...wiring} className="field" value={value} onChange={(event) => onChange(event.target.value as Value)}>{choices}</select>}
    </Field>
  );
}
