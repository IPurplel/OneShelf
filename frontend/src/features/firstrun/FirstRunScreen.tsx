import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button, LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { Field, TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Advanced } from "@/features/settings/Advanced";
import { Choice } from "@/features/settings/Choice";
import { Panel, Waiting } from "@/features/settings/Panel";
import { FolderField } from "@/features/storage/StoragePanel";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";

type Mode = "local" | "lan" | "remote";
type FirstRunState = {
  state: "pending" | "completed";
  access_mode: Mode | null;
  storage: { id: string; name: string; path: string; default: boolean }[];
  remote: { canonical_hostname: string | null; passkey_registered: boolean };
  /** `home_networks`: where this computer and its router are, as far as it knows. Trusted only once a manager says so. */
  network?: { trusted_networks: string[]; home_networks?: string[] };
  sources_installed: number;
};
/** What is being sent, so that a refusal stands beside what was refused. */
type Part = "storage" | "access" | "finish";

/** `remote` is offered only where it was chosen before: nobody can sign in from outside yet (see RemotePanel). */
const MODES = ["local", "lan", "remote"] as const;
const onThisDevice = () => /^(localhost|127\.|\[::1\])/.test(window.location.hostname);
const lines = (written: string) => written.split("\n").map((line) => line.trim()).filter(Boolean);

/**
 * The setting up of a new OneShelf (Master §29): where it keeps books and who can reach it, on one page. What the library
 * can find out by itself is filled in, so that an ordinary installation is one look and one press. It is never a gate. The library works from the first moment, and everything here can be changed later in the settings.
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
  const { t, tn, language, errorText } = useI18n();
  const navigate = useNavigate();
  const [roots, setRoots] = useState(known.storage);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const homes = known.network?.trusted_networks.length ? known.network.trusted_networks : known.network?.home_networks ?? [];
  // The phone is what OneShelf is for, so that comes first wherever home is known.
  const [mode, setMode] = useState<Mode>(known.access_mode ?? (onThisDevice() && homes.length === 0 ? "local" : "lan"));
  const [networks, setNetworks] = useState(homes.join("\n"));
  /** Numbers are asked for only where the library could not find them, or would not take them. */
  const [asksNumbers, setAsksNumbers] = useState(homes.length === 0);
  const [hostname, setHostname] = useState(known.remote.canonical_hostname ?? "");
  const [refused, setRefused] = useState<{ part: Part; text: string } | null>(null);
  const [needsPasskey, setNeedsPasskey] = useState(false);
  const [busy, setBusy] = useState(false);

  const asksFolder = roots.length === 0 || adding;
  const missing = [asksFolder && path.trim() === "" && t("first.missing.folder"), mode === "lan" && lines(networks).length === 0 && t("first.missing.networks"),
    mode === "remote" && hostname.trim() === "" && t("first.missing.hostname")].filter((each) => each !== false);
  const problem = (part: Part) => (refused?.part === part ? refused.text : null);
  const home = roots.find((root) => root.default) ?? roots[0];

  const finish = async () => {
    if (busy || missing.length > 0) return;
    setBusy(true);
    setRefused(null);
    setNeedsPasskey(false);
    let part: Part = "storage";
    try {
      if (asksFolder) {
        // The first is called "Library", and another what its folder is called.
        const name = (roots.length > 0 && path.trim().split(/[\\/]/).filter(Boolean).at(-1)) || t("first.storage.default");
        const added = await api.post<FirstRunState["storage"][number]>("/api/first-run/storage", { name: name.slice(0, 100), path: path.trim() });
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
      if (part === "access") setAsksNumbers(true);
    }
    setBusy(false);
  };

  const numbers = (
    <Field label={t("first.access.networks")} hint={t("first.access.networksHint")} problem={problem("access")}>
      {(wiring) => <textarea {...wiring} className="field field--area" dir="ltr" rows={2} spellCheck={false} value={networks} onChange={(event) => setNetworks(event.target.value)} />}
    </Field>
  );
  return (
    <form className="stack" noValidate onSubmit={(event) => { event.preventDefault(); void finish(); }}>
      <Panel title={t("first.storage.title")} help={asksFolder ? t("first.storage.help") : undefined}>
        {asksFolder ? <>
          <FolderField label={t("storage.folder")} value={path} onChange={setPath} problem={problem("storage")} />
          {adding && <div className="panel__actions"><Button onClick={() => setAdding(false)}>{t("first.storage.keep")}</Button></div>}
        </> : <>
          <p>{t("first.storage.ready", { name: isolate(home?.name ?? "") })}</p>
          <p className="panel__help"><bdi className="literal-path" dir="ltr">{home?.path}</bdi></p>
          <div className="panel__actions"><Button onClick={() => setAdding(true)}>{t("first.storage.another")}</Button></div>
        </>}
      </Panel>

      <Panel title={t("first.access.title")}>
        <Choice label={t("first.access.choose")} value={mode} onChange={setMode}
                options={MODES.filter((each) => each !== "remote" || known.access_mode === "remote").map((each) => ({ value: each, label: t(`first.access.${each}`), hint: t(`first.access.${each}Help`) }))} />
        {mode === "local" && !onThisDevice() && <Notice kind="problem">{t("first.access.localWarning")}</Notice>}
        {mode === "lan" && (asksNumbers ? <>{homes.length === 0 && <p className="panel__help">{t("first.access.networksNone")}</p>}{numbers}</>
          : <Advanced label={t("first.access.networks")}>{numbers}</Advanced>)}
        {mode === "remote" && <TextField label={t("remote.host")} hint={t("remote.hostHelp")} problem={problem("access")} dir="ltr" inputMode="url" autoCapitalize="none" spellCheck={false} value={hostname} onChange={setHostname} />}
        {mode === "local" && problem("access") && <Notice kind="problem">{problem("access")}</Notice>}
      </Panel>

      <p className="panel__help">{known.sources_installed > 0 ? tn("first.sources.included", known.sources_installed) : t("first.sources.none")}</p>
      {needsPasskey && <Notice title={t("first.passkey.title")} action={<LinkButton variant="primary" to="/settings/advanced#remote">{t("first.passkey.go")}</LinkButton>}>{t("first.passkey.body")}</Notice>}
      {problem("finish") && <Notice kind="problem">{problem("finish")}</Notice>}
      <div className="panel__actions panel__actions--last">
        {missing.length > 0 && <p id="first-missing">{t("first.missing", { what: new Intl.ListFormat(language).format(missing) })}</p>}
        <LinkButton to="/">{t("first.skip")}</LinkButton>
        <Button type="submit" variant="primary" busy={busy} disabled={missing.length > 0} aria-describedby={missing.length > 0 ? "first-missing" : undefined}>{t("first.finish")}</Button>
      </div>
    </form>
  );
}
