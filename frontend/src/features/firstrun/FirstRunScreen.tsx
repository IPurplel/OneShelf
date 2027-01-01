import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Field, TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Choice } from "@/features/settings/Choice";
import { Panel, Waiting } from "@/features/settings/Panel";
import { FolderField } from "@/features/storage/StoragePanel";
import { useI18n } from "@/i18n/i18n";

type Mode = "local" | "lan" | "remote";
type FirstRunState = {
  state: "pending" | "completed";
  access_mode: Mode | null;
  storage: { id: string; name: string; path: string; default: boolean }[];
  remote: { canonical_hostname: string | null; passkey_registered: boolean };
  network?: { trusted_networks: string[] };
  sources_installed: number;
};
/** What is being sent, so that a refusal stands beside what was refused. */
type Part = "storage" | "access" | "finish";

/** `remote` is offered only where it was chosen before: nobody can sign in from outside yet (see RemotePanel). */
const MODES = ["local", "lan", "remote"] as const;
const onThisDevice = () => /^(localhost|127\.|\[::1\])/.test(window.location.hostname);
const lines = (written: string) => written.split("\n").map((line) => line.trim()).filter(Boolean);

/**
 * The setting up of a new OneShelf (Master §29): where it keeps books and who can reach it, on one page. It is never a
 * gate. The library works from the first moment, and everything here can be changed later in the settings.
 */
export function FirstRunScreen() {
  const { t } = useI18n();
  const { account } = useAccounts();
  const { data, error, reload } = useResource<FirstRunState>("/api/first-run", undefined, { skip: !account.is_manager });
  if (!account.is_manager) {
    return <section className="screen screen--narrow"><Empty level={1} title={t("first.title")} action={<LinkButton to="/">{t("nav.home")}</LinkButton>}>{t("error.code.managerRequired")}</Empty></section>;
  }
  return (
    <section className="screen screen--narrow">
      <div><h1 className="screen__title">{t("first.title")}</h1><p className="panel__help">{t("first.help")}</p></div>
      {data === null ? <Waiting error={error} retry={reload} height={480} /> : <Setup known={data} />}
    </section>
  );
}

function Setup({ known }: { known: FirstRunState }) {
  const { t, tn, errorText } = useI18n();
  const navigate = useNavigate();
  const [roots, setRoots] = useState(known.storage);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [name, setName] = useState(t("first.storage.default"));
  const [mode, setMode] = useState<Mode>(known.access_mode ?? (onThisDevice() ? "local" : "lan"));
  const [networks, setNetworks] = useState(known.network?.trusted_networks.join("\n") ?? "");
  const [hostname, setHostname] = useState(known.remote.canonical_hostname ?? "");
  const [refused, setRefused] = useState<{ part: Part; text: string } | null>(null);
  const [needsPasskey, setNeedsPasskey] = useState(false);
  const [busy, setBusy] = useState(false);

  const asksFolder = roots.length === 0 || adding;
  const ready = (!asksFolder || (path.trim() !== "" && name.trim() !== "")) && (mode !== "lan" || lines(networks).length > 0) && (mode !== "remote" || hostname.trim() !== "");
  const problem = (part: Part) => (refused?.part === part ? refused.text : null);
  const home = roots.find((root) => root.default) ?? roots[0];

  const finish = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setRefused(null);
    setNeedsPasskey(false);
    let part: Part = "storage";
    try {
      if (asksFolder) {
        const added = await api.post<FirstRunState["storage"][number]>("/api/first-run/storage", { name: name.trim(), path: path.trim() });
        // Kept, so that a refusal further on does not add the same folder twice.
        setRoots([...roots, added]);
        setAdding(false);
      }
      part = "access";
      const state = await api.post<FirstRunState>("/api/first-run/access-mode", {
        mode, trusted_networks: mode === "lan" ? lines(networks) : undefined, canonical_hostname: mode === "remote" ? hostname.trim() : undefined,
      });
      part = "finish";
      // From outside, OneShelf opens to a passkey only, so there has to be one before this is done.
      if (mode === "remote" && !state.remote.passkey_registered) setNeedsPasskey(true);
      else {
        await api.post("/api/first-run/finish");
        navigate("/");
      }
    } catch (failure) {
      setRefused({ part, text: errorText(failure) });
    }
    setBusy(false);
  };

  return (
    <form className="stack" noValidate onSubmit={(event) => { event.preventDefault(); void finish(); }}>
      <Panel title={t("first.storage.title")} help={asksFolder ? t("first.storage.help") : undefined}>
        {asksFolder ? <>
          <FolderField label={t("storage.folder")} value={path} onChange={setPath} problem={problem("storage")} />
          <TextField label={t("storage.name")} hint={t("storage.nameHint")} maxLength={100} value={name} onChange={setName} />
          {adding && <div className="panel__actions"><Button onClick={() => setAdding(false)}>{t("first.storage.keep")}</Button></div>}
        </> : <>
          <p>{t("first.storage.ready")} <bdi className="literal-path" dir="ltr">{home?.path}</bdi></p>
          <div className="panel__actions"><Button onClick={() => setAdding(true)}>{t("first.storage.another")}</Button></div>
        </>}
      </Panel>

      <Panel title={t("first.access.title")}>
        <Choice label={t("first.access.choose")} value={mode} onChange={setMode}
                options={MODES.filter((each) => each !== "remote" || known.access_mode === "remote").map((each) => ({ value: each, label: t(`first.access.${each}`), hint: t(`first.access.${each}Help`) }))} />
        {mode === "local" && !onThisDevice() && <Notice kind="problem">{t("first.access.localWarning")}</Notice>}
        {mode === "lan" && (
          <Field label={t("settings.advanced.networks.field")} hint={t("first.access.networksHint")} problem={problem("access")}>
            {(wiring) => <textarea {...wiring} className="field field--area" dir="ltr" rows={3} spellCheck={false} value={networks} onChange={(event) => setNetworks(event.target.value)} />}
          </Field>
        )}
        {mode === "remote" && <TextField label={t("remote.host")} hint={t("remote.hostHelp")} problem={problem("access")} dir="ltr" inputMode="url" autoCapitalize="none" spellCheck={false} value={hostname} onChange={setHostname} />}
        {mode === "local" && problem("access") && <Notice kind="problem">{problem("access")}</Notice>}
      </Panel>

      <p className="panel__help">{known.sources_installed > 0 ? tn("first.sources.included", known.sources_installed) : t("first.sources.none")}</p>
      {needsPasskey && <Notice title={t("first.passkey.title")} action={<LinkButton variant="primary" to="/settings/remote">{t("first.passkey.go")}</LinkButton>}>{t("first.passkey.body")}</Notice>}
      {problem("finish") && <Notice kind="problem">{problem("finish")}</Notice>}
      <div className="panel__actions">
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>{t("first.finish")}</Button>
        <LinkButton to="/">{t("first.skip")}</LinkButton>
      </div>
    </form>
  );
}
