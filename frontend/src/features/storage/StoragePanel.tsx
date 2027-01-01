import { useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { TextField } from "@/components/Field";
import { FolderPicker } from "@/components/FolderPicker";
import { MenuButton } from "@/components/Menu";
import { Notice } from "@/components/Notice";
import { toast } from "@/components/Toast";
import { Panel, Waiting } from "@/features/settings/Panel";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";

type Root = {
  id: string; name: string; path: string; is_default: boolean; available: boolean; reason: string | null;
  total?: number; free?: number; reserve?: number;
};
type Scan = { missing: number; corrupt: number; restored: number; relocated: number; unavailable_roots: string[] };

/**
 * Where the library's files are. A disk that is not there is "not connected", never "files missing": nothing is cleaned
 * up and nothing is called lost.
 */
export function StoragePanel() {
  const { t, errorText } = useI18n();
  const { data, error, reload } = useResource<{ roots: Root[] }>("/api/storage");
  const [adding, setAdding] = useState(false);
  const [moving, setMoving] = useState<Root | null>(null);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<Scan | null>(null);

  const makeDefault = async (root: Root) => {
    try {
      await api.post(`/api/storage/roots/${root.id}/default`);
      toast.success(t("storage.madeDefault", { name: root.name }));
    } catch (failure) {
      toast.error(errorText(failure));
    }
    reload();
  };
  const scan = async () => {
    setScanning(true);
    setFound(null);
    try {
      setFound(await api.post("/api/storage/scan"));
    } catch (failure) {
      toast.error(errorText(failure));
    }
    setScanning(false);
    reload();
  };

  return (
    <Panel id="storage" title={t("storage.title")}>
      {data === null ? <Waiting error={error} retry={reload} height={330} /> : <>
        {data.roots.length === 0 && <p className="panel__help">{t("storage.empty")}</p>}
        <ul className="rows">{data.roots.map((root) => (
          <li key={root.id} className="rows__row">
            <div className="rows__words">
              <p className="rows__name"><bdi>{root.name}</bdi></p>
              {root.available ? <>
                <span className="bar" aria-hidden="true"><span style={{ inlineSize: `${Math.round(100 * (1 - (root.free ?? 0) / (root.total || 1)))}%` }} /></span>
                <p className="rows__note">{t("storage.free", { free: isolate(bytes(root.free ?? 0)), total: isolate(bytes(root.total ?? 0)) })} {t("storage.reserve", { reserve: isolate(bytes(root.reserve ?? 0)) })}</p>
              </> : <p className="rows__bad">{t("storage.unavailable")} {root.reason}</p>}
              {root.is_default && <p className="rows__note">{t("storage.default")}</p>}
              <p className="rows__note"><bdi className="literal-path" dir="ltr">{root.path}</bdi></p>
            </div>
            <MenuButton label={t("storage.more", { name: root.name })} title={root.name} entries={[
              ...(!root.is_default && root.available ? [{ label: t("storage.makeDefault"), icon: "check" as const, onSelect: () => void makeDefault(root) }] : []),
              { label: t("storage.move"), icon: "folder", onSelect: () => setMoving(root) },
            ]} />
          </li>
        ))}</ul>
        {found && <Found {...found} />}
        <div className="panel__actions">
          <Button icon="plus" onClick={() => setAdding(true)}>{t("storage.add")}</Button>
          <Button busy={scanning} onClick={() => void scan()}>{t("storage.scan")}</Button>
        </div>
      </>}
      {adding && <AddPlace onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
      {moving && <MovePlace root={moving} onClose={() => setMoving(null)} onDone={() => { setMoving(null); reload(); }} />}
    </Panel>
  );
}

/** What a check of the files found. The library counts what changed since the last one, so the words say "new". */
function Found({ missing, corrupt, restored, relocated, unavailable_roots }: Scan) {
  const { t, tn } = useI18n();
  const again = restored + relocated, bad = missing + corrupt > 0;
  return (
    <Notice kind={bad ? "problem" : "success"}>
      {!bad && <p>{t("storage.scan.fine")}</p>}
      {missing > 0 && <p>{tn("storage.scan.missing", missing)}</p>}
      {corrupt > 0 && <p>{tn("storage.scan.corrupt", corrupt)}</p>}
      {again > 0 && <p>{tn("storage.scan.again", again)}</p>}
      {unavailable_roots.length > 0 && <p>{t("storage.scan.unavailable")}</p>}
    </Notice>
  );
}

/** A folder of the computer OneShelf runs on: written, or found by looking through it. */
export function FolderField({ label, value, onChange, autoFocus = false, problem }: { label: string; value: string; onChange: (path: string) => void; autoFocus?: boolean; problem?: string | null }) {
  const { t } = useI18n();
  const [browsing, setBrowsing] = useState(false);
  return <>
    <TextField label={label} dir="ltr" spellCheck={false} autoCapitalize="none" autoFocus={autoFocus} problem={problem} value={value} onChange={onChange} />
    <div className="panel__actions"><Button icon="folder" onClick={() => setBrowsing(true)}>{t("storage.browse")}</Button></div>
    {browsing && <FolderPicker onSelect={onChange} onClose={() => setBrowsing(false)} />}
  </>;
}

/** Sends one request at a time and keeps what was written when it is refused. */
function useSending() {
  const { errorText } = useI18n();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (call: () => Promise<unknown>, done: () => void) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await call();
      done();
    } catch (failure) {
      setProblem(errorText(failure));
      setBusy(false);
    }
  };
  return { busy, problem, send };
}

function AddPlace({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const { busy, problem, send } = useSending();
  return (
    <Dialog title={t("storage.addTitle")} onClose={() => { if (!busy) onClose(); }} actions={<>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" busy={busy} disabled={path.trim() === "" || name.trim() === ""}
              onClick={() => void send(() => api.post("/api/storage/roots", { name: name.trim(), path: path.trim() }), onDone)}>{t("storage.addAction")}</Button>
    </>}>
      {problem && <Notice kind="problem">{problem}</Notice>}
      <FolderField autoFocus label={t("storage.folder")} value={path} onChange={setPath} />
      <TextField label={t("storage.name")} hint={t("storage.nameHint")} maxLength={80} value={name} onChange={setName} />
    </Dialog>
  );
}

function MovePlace({ root, onClose, onDone }: { root: Root; onClose: () => void; onDone: () => void }) {
  const { t, tn } = useI18n();
  const [path, setPath] = useState("");
  const { busy, problem, send } = useSending();
  const move = async () => {
    const { files } = await api.post<{ files: number }>(`/api/storage/roots/${root.id}/migrate`, { path: path.trim() });
    toast.success(tn("storage.moved", files));
  };
  return (
    <Dialog title={t("storage.moveTitle", { name: root.name })} onClose={() => { if (!busy) onClose(); }} actions={<>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" busy={busy} disabled={path.trim() === ""} onClick={() => void send(move, onDone)}>{t("storage.moveAction")}</Button>
    </>}>
      <p>{t("storage.moveBody")}</p>
      {problem && <Notice kind="problem">{problem}</Notice>}
      {busy ? <p role="status">{t("storage.moving")}</p> : <FolderField autoFocus label={t("storage.moveField")} value={path} onChange={setPath} />}
    </Dialog>
  );
}
