import { useId, useState } from "react";
import { useLocation } from "react-router-dom";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { deviceName } from "@/features/profiles/deviceName";
import { Panel, Waiting } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";

type Passkey = { credential_id: string; label: string; created_at: string; last_used_at: string | null };
type Remote = {
  canonical_hostname: string | null; passkeys: Passkey[];
  sessions: { id: string; label: string; last_active_at: string; current: boolean }[];
  recovery: { configured: boolean };
  /** There for an account manager only. */
  network: object;
};
/** Anybody but an account manager is told less. */
type Answer = Remote | { access: string };

/** The browser makes the key and keeps it; OneShelf only ever sees the public half. */
type WebAuthn = { parseCreationOptionsFromJSON(json: unknown): PublicKeyCredentialCreationOptions };

/**
 * The end of the advanced settings, and no more than that: the library refuses every visit from outside before one could
 * sign in, so this says so first. What can be prepared is one press further, or open for who was sent here.
 */
export function OutsidePanel() {
  const { t } = useI18n();
  const [open, setOpen] = useState(useLocation().hash === "#remote");
  const inside = useId();
  return <>
    <Panel id="remote" title={t("settings.remote")} help={t("remote.notReady")}>
      <div className="panel__actions"><Button aria-expanded={open} aria-controls={inside} onClick={() => setOpen(!open)}>{t("remote.prepare")}</Button></div>
    </Panel>
    {open && <div id={inside} className="stack"><RemotePanel /></div>}
  </>;
}

/**
 * What access from outside will need. First the address, because a passkey belongs to one; then the passkeys, the devices
 * that are signed in, and the code for the day every passkey is lost.
 */
export function RemotePanel() {
  const { t } = useI18n();
  const { data, error, reload } = useResource<Answer>("/api/auth/state");
  if (data === null) return <Panel title={t("remote.address")}><Waiting error={error} retry={reload} /></Panel>;
  if (!("network" in data)) return <Notice>{t("error.code.managerRequired")}</Notice>;
  return <>
    {data.canonical_hostname === null ? <Address onSaved={reload} /> : <>
      <Panel title={t("remote.address")}><p><bdi className="remote__host" dir="ltr">{data.canonical_hostname}</bdi></p></Panel>
      <Keys {...data} reload={reload} />
    </>}
  </>;
}

function Address({ onSaved }: { onSaved: () => void }) {
  const { t, errorText } = useI18n();
  const [hostname, setHostname] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api.post("/api/auth/hostname", { hostname: hostname.trim() });
      onSaved();
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
  };
  return (
    <Panel title={t("remote.off")} help={t("remote.off.help")}>
      <form className="stack" noValidate onSubmit={(event) => { event.preventDefault(); if (!busy && hostname.trim() !== "") void save(); }}>
        <TextField label={t("remote.host")} hint={t("remote.hostHelp")} problem={problem} dir="ltr" inputMode="url" autoCapitalize="none" spellCheck={false}
                   value={hostname} onChange={setHostname} />
        <div className="panel__actions"><Button type="submit" variant="primary" busy={busy} disabled={hostname.trim() === ""}>{t("remote.saveHost")}</Button></div>
      </form>
    </Panel>
  );
}

type Asking = { what: "passkey"; key: Passkey } | { what: "code" } | { what: "reset" };

function Keys({ passkeys, sessions, recovery, reload }: Remote & { reload: () => void }) {
  const { t, date, errorText } = useI18n();
  const [label, setLabel] = useState("");
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const canMake = typeof PublicKeyCredential !== "undefined";

  const add = async () => {
    setMaking(true);
    setProblem(null);
    const name = label.trim() || t("remote.passkeyDefault");
    try {
      const ceremony = await api.post<{ ceremony_id: string; options: unknown }>("/api/auth/passkeys/register/options", { label: name });
      const credential = await navigator.credentials.create({
        publicKey: (PublicKeyCredential as unknown as WebAuthn).parseCreationOptionsFromJSON(ceremony.options),
      }).catch(() => null) as (PublicKeyCredential & { toJSON(): unknown }) | null;
      if (credential === null) setProblem(t("remote.cancelled"));
      else {
        const made = await api.post<{ recovery_code: string | null }>("/api/auth/passkeys/register", { ceremony_id: ceremony.ceremony_id, label: name, response: credential.toJSON() });
        if (made.recovery_code !== null) setCode(made.recovery_code);
        toast.success(t("remote.passkeyAdded"));
        setLabel("");
      }
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setMaking(false);
    reload();
  };
  const run = async (call: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await call();
    } catch (failure) {
      toast.error(errorText(failure));
    }
    setBusy(false);
    setAsking(null);
    reload();
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("remote.codeCopied"));
    } catch {
      toast.error(t("quotes.copyFailed"));
    }
  };

  return <>
    <Panel title={t("remote.passkeys")} help={t("remote.passkeys.help")}>
      {passkeys.length === 0 ? <p>{t("remote.noPasskeys")}</p> : (
        <ul className="rows">{passkeys.map((key) => (
          <li key={key.credential_id} className="rows__row">
            <div className="rows__words">
              <p className="rows__name"><bdi>{key.label}</bdi></p>
              <p className="rows__note">{key.last_used_at ? t("account.devices.active", { date: date(key.last_used_at) }) : t("remote.passkeyMade", { date: date(key.created_at) })}</p>
            </div>
            <Button aria-label={t("remote.removePasskeyOf", { name: key.label })} onClick={() => setAsking({ what: "passkey", key })}>{t("remote.removePasskey")}</Button>
          </li>
        ))}</ul>
      )}
      {canMake ? (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (!making) void add(); }}>
          <TextField label={t("remote.passkeyLabel")} hint={t("remote.passkeyLabel.hint")} problem={problem} maxLength={80} value={label} onChange={setLabel} />
          <div className="panel__actions"><Button type="submit" variant="primary" busy={making}>{t("remote.addPasskey")}</Button></div>
        </form>
      ) : <Notice>{t("remote.noWebAuthn")}</Notice>}
    </Panel>

    <Panel title={t("remote.recovery")} help={t(recovery.configured ? "remote.recoverySet" : "remote.recoveryNone")}>
      {code && (
        <Notice kind="success" title={t("remote.codeOnce")} action={<Button icon="copy" onClick={() => void copy(code)}>{t("quotes.copy")}</Button>}>
          <code className="remote__code" dir="ltr">{code}</code>
        </Notice>
      )}
      <div className="panel__actions"><Button onClick={() => setAsking({ what: "code" })}>{t("remote.newCode")}</Button></div>
    </Panel>

    <Panel title={t("remote.sessions")}>
      {sessions.length === 0 ? <p className="panel__help">{t("remote.noSessions")}</p> : (
        <ul className="rows">{sessions.map((each) => (
          <li key={each.id} className="rows__row">
            <div className="rows__words">
              <p className="rows__name">{deviceName(each.label, t)}</p>
              <p className="rows__note">{each.current ? t("account.devices.here") : t("account.devices.active", { date: date(each.last_active_at, { dateStyle: "medium", timeStyle: "short" }) })}</p>
            </div>
            <Button aria-label={t("account.devices.endOf", { device: deviceName(each.label, t) })} onClick={() => void run(() => api.delete(`/api/auth/sessions/${each.id}`))}>{t("account.devices.end")}</Button>
          </li>
        ))}</ul>
      )}
    </Panel>

    <Panel title={t("remote.reset.heading")} help={t("remote.reset.help")}>
      <div className="panel__actions"><Button onClick={() => setAsking({ what: "reset" })}>{t("remote.reset")}</Button></div>
    </Panel>

    {asking?.what === "passkey" && <ConfirmDialog danger title={t("remote.removePasskey.title", { name: asking.key.label })} body={t("remote.removePasskey.body")} confirmLabel={t("remote.removePasskey")}
      busy={busy} onCancel={() => setAsking(null)} onConfirm={() => void run(() => api.delete(`/api/auth/passkeys/${asking.key.credential_id}`))} />}
    {asking?.what === "code" && <ConfirmDialog title={t("remote.newCode.title")} body={t(recovery.configured ? "remote.codeReplaces" : "remote.newCode.body")} confirmLabel={t("remote.newCode")}
      busy={busy} onCancel={() => setAsking(null)} onConfirm={() => void run(async () => setCode((await api.post<{ recovery_code: string }>("/api/auth/recovery/regenerate")).recovery_code))} />}
    {asking?.what === "reset" && <ConfirmDialog danger title={t("remote.reset.title")} body={t("remote.resetBody")} confirmLabel={t("remote.reset")}
      busy={busy} onCancel={() => setAsking(null)} onConfirm={() => void run(() => api.post("/api/auth/lan-recovery"))} />}
  </>;
}
