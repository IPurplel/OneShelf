import { useCallback, useEffect, useState } from "react";

import { api } from "@/api/client";
import { useI18n } from "@/i18n/i18n";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { Notice } from "./Notice";
import { Skeleton } from "./Skeleton";

/** `kind` only where choosing begins: what makes each of those places known. */
type BrowseEntry = { name: string; path: string; kind?: "storage" | "disk" | "home" | "all" };
type BrowseResponse = { parent: string | null; current?: string; entries: BrowseEntry[] };

export function FolderPicker({ onSelect, onClose }: {
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [current, setCurrent] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const browse = useCallback(async (path: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<BrowseResponse>("/api/storage/browse", { path });
      setCurrent(data.current ?? path);
      setParent(data.parent ?? null);
      setEntries(data.entries);
    } catch {
      setError(t("storage.browse.error"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void browse(""); }, [browse]);

  const nameOf = ({ name, kind }: BrowseEntry) => (kind === "home" || kind === "all" ? t(`storage.browse.${kind}`) : name);
  return (
    <Dialog title={t("storage.browse.title")} onClose={onClose} actions={<>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" disabled={!current} onClick={() => { onSelect(current); onClose(); }}>{t("storage.browse.select")}</Button>
    </>}>
      {current && <p className="folderpicker__current literal-path">{current}</p>}
      {(parent !== null || current) && <div className="panel__actions">
        {parent !== null && <Button icon="folderUp" onClick={() => void browse(parent)}>{t("storage.browse.up")}</Button>}
        {current && <Button variant="ghost" onClick={() => void browse("")}>{t("storage.browse.start")}</Button>}
      </div>}
      {loading && <Skeleton />}
      {error && <Notice kind="problem">{error}</Notice>}
      {!loading && error === null && entries.length === 0 && <p>{t("storage.browse.empty")}</p>}
      {!loading && entries.length > 0 && (
        <ul className="folderpicker__list">
          {entries.map((entry) => (
            <li key={entry.path}>
              <button type="button" className="folderpicker__entry" onClick={() => void browse(entry.path)}>
                <Icon name="folder" size={20} />
                <span><bdi>{nameOf(entry)}</bdi>{entry.kind === "storage" ? <span className="folderpicker__note">{t("storage.browse.used")}</span>
                  : entry.kind && <bdi className="folderpicker__note" dir="ltr">{entry.path}</bdi>}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
