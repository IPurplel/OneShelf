import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Empty } from "@/components/Empty";
import { TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { WorkCard } from "@/components/WorkCard";
import { WorkRowSkeleton } from "@/components/WorkGrid";
import { WorkRow } from "@/components/WorkRow";
import { useI18n } from "@/i18n/i18n";
import type { Collection } from "./shelves";
import "./more.css";

/** Shelves you make yourself ("Novels", "For the summer"), each drawn as a real shelf of its covers. */
export function MyShelves() {
  const { t, tn } = useI18n();
  const { data, error, reload } = useResource<{ collections: Collection[] }>("/api/collections");
  const [creating, setCreating] = useState(false);

  if (error !== null) return <Notice kind="problem" action={<Button onClick={reload}>{t("reader.retry")}</Button>}>{error === "offline" ? t("state.offline") : error}</Notice>;
  if (data === null) return <WorkRowSkeleton />;
  const shelves = data.collections ?? [];
  return (
    <div className="myshelves">
      {shelves.length === 0
        ? <Empty title={t("shelves.none")} action={<Button variant="primary" onClick={() => setCreating(true)}>{t("shelves.new")}</Button>}>{t("shelves.empty")}</Empty>
        : <Button icon="plus" className="myshelves__make" onClick={() => setCreating(true)}>{t("shelves.new")}</Button>}
      {shelves.map((collection) => collection.works.length > 0
        ? <WorkRow key={collection.id} title={collection.name} to={`/shelves/${collection.id}`}
                   allLabel={collection.work_count > collection.works.length ? tn("shelves.count", collection.work_count) : undefined}>
            {collection.works.map((work) => <WorkCard key={work.work_id} work={work} />)}
          </WorkRow>
        : <section key={collection.id} className="workrow" aria-label={collection.name}>
            <div className="workrow__head">
              <h2><bdi>{collection.name}</bdi></h2>
              <Link className="workrow__all" to={`/shelves/${collection.id}`}>{t("work.open")}</Link>
            </div>
            <p className="cards__meta">{t("shelves.emptyShelf")}</p>
          </section>)}
      {creating && <NameDialog title={t("shelves.new")} action={t("shelves.create")} onClose={() => setCreating(false)}
                               save={(name) => api.post("/api/collections", { name })} onSaved={reload} />}
    </div>
  );
}

/** The name of a shelf, new or changed. */
export function NameDialog({ title, action, was = "", save, onSaved, onClose }: {
  title: string; action: string; was?: string; save: (name: string) => Promise<unknown>; onSaved: () => void; onClose: () => void;
}) {
  const { t, errorText } = useI18n();
  const [name, setName] = useState(was);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === "") { setProblem(t("shelves.nameMissing")); return; }
    setBusy(true);
    try {
      await save(name.trim());
      onSaved();
      onClose();
    } catch (error) {
      setProblem(errorText(error));
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="shelf__name" onSubmit={(event) => void submit(event)}>
        <TextField label={t("shelves.name")} hint={t("shelves.nameHint")} value={name} maxLength={120} problem={problem} autoFocus
                   onChange={(next) => { setName(next); setProblem(null); }} />
        <div className="dialog__actions">
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" busy={busy}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}
