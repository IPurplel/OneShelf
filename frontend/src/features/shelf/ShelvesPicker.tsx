import { type FormEvent, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { api } from "@/api/client";
import { Button } from "@/components/Button";
import { TextField } from "@/components/Field";
import { Notice } from "@/components/Notice";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";
import { isolate } from "@/lib/format";
import type { Collection } from "./shelves";
import "./shelf.css";

/** Which of your shelves a work stands on: tick to put it there, untick to take it off, or make a new one. */
export function ShelvesPicker({ workId, title, onClose }: { workId: string; title: string; onClose: () => void }) {
  const { t, errorText } = useI18n();
  const [shelves, setShelves] = useState<Collection[] | null>(null);
  const [holding, setHolding] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const load = async () => {
    try {
      const [list, member] = await Promise.all([
        api.get<{ collections: Collection[] }>("/api/collections"),
        api.get<{ collection_ids: string[] }>(`/api/works/${workId}/collections`),
      ]);
      setShelves(list.collections);
      setHolding(new Set(member.collection_ids));
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  useEffect(() => { void load(); }, [workId]);   // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (id: string, on: boolean) => {
    setProblem(null);
    setHolding((current) => {
      const next = new Set(current);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
    try {
      await (on ? api.post(`/api/collections/${id}/works/${workId}`)
                : api.delete(`/api/collections/${id}/works/${workId}`));
    } catch (error) {
      setProblem(errorText(error));
      void load();
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setProblem(null);
    try {
      const made = await api.post<{ id: string }>("/api/collections", { name: name.trim() });
      await api.post(`/api/collections/${made.id}/works/${workId}`);
      setName("");
      await load();
    } catch (error) {
      setProblem(errorText(error));
    }
  };

  return createPortal(
    <Sheet title={t("shelves.pickTitle", { title: isolate(title) })} onClose={onClose}>
      <p className="cards__meta">{t("shelves.pickHelp")}</p>
      {problem !== null && <Notice kind="problem">{problem}</Notice>}
      {shelves !== null && shelves.length > 0 && (
        <ul className="shelf__picker" role="list">
          {shelves.map((shelf) => (
            <li key={shelf.id}>
              <label className="panel__choice">
                <input type="checkbox" checked={holding.has(shelf.id)} onChange={(event) => void toggle(shelf.id, event.target.checked)} />
                <bdi>{shelf.name}</bdi>
              </label>
            </li>
          ))}
        </ul>
      )}
      <form className="shelf__new" onSubmit={(event) => void create(event)}>
        <TextField label={t("shelves.new")} hint={t("shelves.nameHint")} value={name} maxLength={120} onChange={setName} />
        <Button type="submit">{t("shelves.createAndAdd")}</Button>
      </form>
    </Sheet>, document.body);
}
