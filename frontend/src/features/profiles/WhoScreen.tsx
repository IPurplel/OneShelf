import { useState } from "react";

import { api, retryAfter } from "@/api/client";
import type { Account } from "@/api/types";
import { AccountBook } from "@/components/AccountBook";
import { Button } from "@/components/Button";
import { PasswordField } from "@/components/Field";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { useI18n } from "@/i18n/i18n";
import { useCountdown } from "@/lib/useCountdown";

/** "Who is reading?": everybody's book on one shelf. An account without a password opens at once. */
export function WhoScreen({ accounts, onChosen }: { accounts: readonly Account[]; onChosen: () => void }) {
  const { t, errorText, number } = useI18n();
  const [chosen, setChosen] = useState<Account | null>(accounts.length === 1 ? accounts[0]! : null);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wait, startWait] = useCountdown();

  const enter = async (account: Account) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post(`/api/profiles/${encodeURIComponent(account.id)}/select`,
        { remember, ...(account.is_protected ? { password } : {}) });
      onChosen();
    } catch (error) {
      setProblem(errorText(error));
      startWait(retryAfter(error));
      setBusy(false);
    }
  };
  const choose = (account: Account) => {
    setChosen(account);
    setPassword("");
    startWait(0);
    setProblem(null);
    if (!account.is_protected) void enter(account);
  };

  return (
    <main className="who">
      <h1 className="who__title">{t("who.title")}</h1>
      <ul className="who__shelf" role="list">
        {accounts.map((account) => (
          <li key={account.id}>
            <button type="button" className="who__person" aria-pressed={chosen?.id === account.id} disabled={busy} onClick={() => choose(account)}>
              <AccountBook icon={account.icon} color={account.color} size="standing" chosen={chosen?.id === account.id} locked={account.is_protected} />
              <Ledge read={chosen?.id === account.id ? 1 : 0} />
              <bdi className="who__name">{account.name}</bdi>
            </button>
          </li>
        ))}
      </ul>
      {problem !== null && !chosen?.is_protected && <Notice kind="problem">{problem}</Notice>}
      {chosen?.is_protected && (
        // Keyed by the person: another book starts with an empty field, and the focus goes to it.
        <form key={chosen.id} className="who__enter" onSubmit={(event) => { event.preventDefault(); if (!busy && wait === 0) void enter(chosen); }}>
          <div className="who__form">
            {/* Lets a password manager keep one password for each person. */}
            <input type="text" name="username" autoComplete="username" value={chosen.name} readOnly hidden />
            <PasswordField label={t("who.passwordOf", { name: chosen.name })} autoComplete="current-password" autoFocus required
                           value={password} onChange={setPassword} problem={problem} />
            {/* What was typed stays; only the button waits. */}
            <Button type="submit" variant="primary" busy={busy || wait > 0}>
              {wait > 0 ? t("who.wait", { time: `${number(Math.floor(wait / 60))}:${number(wait % 60, { minimumIntegerDigits: 2 })}` }) : t("who.enter")}
            </Button>
          </div>
          <Switch label={t("who.remember")} on={remember} onChange={setRemember} />
          <p className="who__hint">{t("who.forgot")}</p>
        </form>
      )}
    </main>
  );
}
