import { useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Field } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { Panel, Waiting } from "./Panel";

type AuthState = {
  access: "loopback" | "lan" | "remote";
  /** Only an account manager is told. */
  network?: { trusted_networks: string[]; gateway_warning: { address: string } | null };
};
type Diagnostics = { entries: number; size_bytes: number; max_bytes: number; max_age_days: number };

/** Which networks count as home. The library checks each one: widening them widens who gets in without a passkey. */
export function NetworksPanel() {
  const { t, errorText } = useI18n();
  const { data, error, reload } = useResource<AuthState>("/api/auth/state");
  const [networks, setNetworks] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (written: string) => {
    setProblem(null);
    setBusy(true);
    try {
      await api.post("/api/auth/networks", { trusted_networks: written.split("\n").map((line) => line.trim()).filter(Boolean) });
      toast.success(t("settings.advanced.saved"));
      setNetworks(null);
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
    reload();
  };

  const written = networks ?? data?.network?.trusted_networks.join("\n") ?? "";
  return (
    <Panel title={t("settings.advanced.networks")} help={t("settings.advanced.networksHelp")}>
      {data === null ? <Waiting error={error} retry={reload} height={220} /> : !data.network ? <Notice>{t("error.code.managerRequired")}</Notice> : (
        <form className="stack" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(written); }}>
          {data.network.gateway_warning && <Notice kind="problem">{t("remote.gateway", { address: isolate(data.network.gateway_warning.address) })}</Notice>}
          <p>{t(`settings.advanced.access.${data.access}`)}</p>
          <Field label={t("settings.advanced.networks.field")} problem={problem}>
            {(wiring) => <textarea {...wiring} className="field field--area" dir="ltr" rows={3} spellCheck={false} value={written} onChange={(event) => setNetworks(event.target.value)} />}
          </Field>
          <div className="panel__actions"><Button type="submit" busy={busy} disabled={networks === null}>{t("settings.advanced.save")}</Button></div>
        </form>
      )}
    </Panel>
  );
}

/** What OneShelf wrote down about its own troubles, kept here and nowhere else. */
export function DiagnosticsPanel() {
  const { t, tn, errorText } = useI18n();
  const { data, error, reload } = useResource<Diagnostics>("/api/diagnostics");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const clear = async () => {
    setBusy(true);
    try {
      await api.delete("/api/diagnostics");
      toast.success(t("settings.advanced.diagnosticsCleared"));
    } catch (failure) {
      toast.error(errorText(failure));
    }
    setBusy(false);
    setAsking(false);
    reload();
  };
  return (
    <Panel title={t("settings.advanced.diagnostics")} help={t("settings.advanced.diagnosticsHelp")}>
      {data === null ? <Waiting error={error} retry={reload} /> : <>
        <p>{tn("settings.advanced.diagnosticsCount", data.entries, { size: isolate(bytes(data.size_bytes)), cap: isolate(bytes(data.max_bytes)) })} {tn("settings.advanced.diagnosticsAge", data.max_age_days)}</p>
        <p className="panel__help">{t("settings.advanced.diagnosticsLocal")}</p>
        <div className="panel__actions"><Button disabled={data.entries === 0} onClick={() => setAsking(true)}>{t("settings.advanced.diagnosticsClear")}</Button></div>
      </>}
      {asking && <ConfirmDialog title={t("settings.advanced.diagnosticsClear.title")} body={t("settings.advanced.diagnosticsClear.body")} confirmLabel={t("settings.advanced.diagnosticsClear")}
                                busy={busy} onCancel={() => setAsking(false)} onConfirm={() => void clear()} />}
    </Panel>
  );
}
