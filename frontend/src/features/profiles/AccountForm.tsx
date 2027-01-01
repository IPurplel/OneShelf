import { useId, useRef, useState, type ReactNode } from "react";

import type { Account } from "@/api/types";
import { ACCOUNT_COLOURS, ACCOUNT_ICONS, AccountBook } from "@/components/AccountBook";
import { Button } from "@/components/Button";
import { PasswordField, TextField } from "@/components/Field";
import { Icon } from "@/components/Icon";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { useI18n } from "@/i18n/i18n";
import { fieldOf } from "./accountProblem";
import "./profiles.css";

export type Look = Pick<Account, "name" | "icon" | "color">;
export type NewAccount = Look & { password?: string };

/** A book nobody here has yet, so that two people do not start with the same one. */
export function freeLook(accounts: readonly Account[]): Look {
  return {
    name: "",
    icon: ACCOUNT_ICONS.find((icon) => accounts.every((each) => each.icon !== icon)) ?? ACCOUNT_ICONS[0],
    color: ACCOUNT_COLOURS.find((color) => accounts.every((each) => each.color !== color)) ?? ACCOUNT_COLOURS[0],
  };
}

/**
 * A name, a book and, for a new account, a password. The book beside the fields is the one that will stand on the
 * shelf, and changes with every choice. `save` rejects with the answer of the library; its sentence then stands where
 * it belongs, and everything written stays.
 */
export function AccountForm({ start, password, save, saveLabel, children }: {
  start: Look;
  /** What the switch says while it is off. Without it, this form is only about the name and the book. */
  password?: { off: string };
  save: (account: NewAccount) => Promise<void>;
  saveLabel: string;
  /** The way out, before the button that saves, as in every dialog. */
  children?: ReactNode;
}) {
  const { t, errorText } = useI18n();
  const group = useId();
  const [look, setLook] = useState(start);
  const [secret, setSecret] = useState("");
  const [asks, setAsks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: ReturnType<typeof fieldOf>; text: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await save({ ...look, name: look.name.trim(), ...(password && asks ? { password: secret } : {}) });
    } catch (error) {
      const field = fieldOf(error);
      setProblem({ field, text: errorText(error) });
      if (field !== null) form.current?.querySelector<HTMLInputElement>(`[data-field=${field}]`)?.focus();
      setBusy(false);
    }
  };
  const said = (field: ReturnType<typeof fieldOf>) => (problem?.field === field ? problem.text : null);

  return (
    <form ref={form} className="accountform" onSubmit={(event) => { event.preventDefault(); if (!busy) void submit(); }}>
      <div className="accountform__book" aria-hidden="true">
        <AccountBook icon={look.icon} color={look.color} size="standing" locked={password !== undefined && asks && secret !== ""} />
        <Ledge />
        <bdi className="accountform__name">{look.name.trim() || t("account.namePlaceholder")}</bdi>
      </div>
      <div className="accountform__fields">
        {problem !== null && problem.field !== "name" && problem.field !== "password" && <Notice kind="problem">{problem.text}</Notice>}
        <TextField label={t("account.name")} value={look.name} onChange={(name) => setLook({ ...look, name })} problem={said("name")}
                   autoComplete="nickname" autoFocus required maxLength={40} data-field="name" />
        <fieldset className="picks">
          <legend>{t("account.colour")}</legend>
          {ACCOUNT_COLOURS.map((color) => (
            <label key={color} className="picks__one picks__one--colour" data-color={color} title={t(`account.colour.${color}`)}>
              <input type="radio" name={`${group}-colour`} checked={look.color === color} aria-label={t(`account.colour.${color}`)}
                     onChange={() => setLook({ ...look, color })} />
              {look.color === color && <Icon name="check" size={20} />}
            </label>
          ))}
        </fieldset>
        <fieldset className="picks">
          <legend>{t("account.icon")}</legend>
          {ACCOUNT_ICONS.map((icon) => (
            <label key={icon} className="picks__one" title={t(`account.icon.${icon}`)}>
              <input type="radio" name={`${group}-icon`} checked={look.icon === icon} aria-label={t(`account.icon.${icon}`)}
                     onChange={() => setLook({ ...look, icon })} />
              <Icon name={icon} size={22} />
            </label>
          ))}
        </fieldset>
        {password && <>
          <Switch label={t("account.withPassword")} hint={asks ? t("account.withPassword.on") : password.off} on={asks} onChange={setAsks} />
          {asks && (
            <PasswordField label={t("account.password")} hint={t("account.newPasswordHint")} problem={said("password")} autoComplete="new-password"
                           value={secret} onChange={setSecret} required minLength={6} maxLength={200} data-field="password" />
          )}
        </>}
        <div className="accountform__actions">
          {children}
          <Button type="submit" variant="primary" busy={busy}>{saveLabel}</Button>
        </div>
      </div>
    </form>
  );
}
