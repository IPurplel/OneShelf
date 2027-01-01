import { type FormEvent, useState } from "react";

import { api } from "@/api/client";
import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Toggle, Toggles } from "@/components/Toggle";
import { toast } from "@/components/Toast";
import { useI18n } from "@/i18n/i18n";

type Tag = { id: string; name: string };

/** The person's own words for a work. Pressing one puts it on or takes it off. */
export function WorkTags({ workId }: { workId: string }) {
  const { t, errorText } = useI18n();
  const all = useResource<{ tags: Tag[] }>("/api/tags");
  const mine = useResource<{ tags: Tag[] }>(`/api/works/${workId}/tags`);
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const [name, setName] = useState("");

  const attempt = async (call: () => Promise<unknown>) => {
    try { await call(); return true; } catch (error) { toast.error(errorText(error)); return false; }
  };
  const set = async (tag: Tag, on: boolean) => {
    setPressed((known) => ({ ...known, [tag.id]: on }));
    const path = `/api/works/${workId}/tags/${tag.id}`;
    if (!await attempt(() => (on ? api.post(path) : api.delete(path)))) setPressed((known) => ({ ...known, [tag.id]: !on }));
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const words = name.trim();
    if (words === "") return;
    const known = all.data?.tags.find((tag) => tag.name.toLocaleLowerCase() === words.toLocaleLowerCase());
    if (known !== undefined) { setName(""); void set(known, true); return; }
    if (await attempt(async () => {
      const made = await api.post<Tag>("/api/tags", { name: words });
      await api.post(`/api/works/${workId}/tags/${made.id}`);
      setPressed((before) => ({ ...before, [made.id]: true }));
    })) { setName(""); all.reload(); }
  };

  const problem = all.error ?? mine.error;
  if (problem !== null) return <p className="work__quiet">{problem}</p>;
  const has = (tag: Tag) => pressed[tag.id] ?? mine.data?.tags.some((each) => each.id === tag.id) ?? false;
  return (
    <div className="worktags">
      {all.data !== null && all.data.tags.length > 0 && (
        <Toggles label={t("tags.title")}>
          {all.data.tags.map((tag) => <Toggle key={tag.id} on={has(tag)} onClick={() => void set(tag, !has(tag))}><bdi>{tag.name}</bdi></Toggle>)}
        </Toggles>
      )}
      <form className="worktags__new" onSubmit={(event) => void create(event)}>
        <input className="field" dir="auto" maxLength={60} aria-label={t("tags.create")} placeholder={t("tags.create")} value={name}
               onChange={(event) => setName(event.target.value)} />
        <Button type="submit" disabled={name.trim() === ""}>{t("tags.add")}</Button>
      </form>
    </div>
  );
}
