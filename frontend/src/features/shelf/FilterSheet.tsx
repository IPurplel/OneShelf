import { useId } from "react";

import { useResource } from "@/api/useApi";
import { Button } from "@/components/Button";
import { Icon, type IconName } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import { Toggle, Toggles } from "@/components/Toggle";
import { useI18n } from "@/i18n/i18n";
import { type Choice, ONLY, type Only, SORTS } from "./choice";
import type { Tag } from "./TagsSheet";
import "./more.css";

const ICON: Record<Only, IconName> = { downloaded: "downloads", favorites: "star", pinned: "pin" };
const without = <T,>(all: readonly T[], one: T) => all.filter((other) => other !== one);

/** In which order, and which of them. Each choice shows on the shelf at once; the button only closes. */
export function FilterSheet({ choice, count, onChange, onTags, onClose }: {
  choice: Choice; count: number; onChange: (next: Partial<Choice>) => void; onTags: () => void; onClose: () => void;
}) {
  const { t, tn } = useI18n();
  const name = useId();
  const { data } = useResource<{ tags: Tag[] }>("/api/tags");
  const tags = data?.tags ?? [];
  return (
    <Sheet title={t("shelf.filter")} onClose={onClose} foot={<Button variant="primary" large wide onClick={onClose}>{tn("shelf.filter.show", count)}</Button>}>
      <fieldset className="panel__group shelf__sort">
        <legend>{t("shelf.sort")}</legend>
        {SORTS.map((sort) => (
          <label key={sort} className="panel__choice">
            <input type="radio" name={name} checked={choice.sort === sort} onChange={() => onChange({ sort })} />{t(`shelf.sort.${sort}`)}
          </label>
        ))}
      </fieldset>
      <section className="shelf__group">
        <h3>{t("shelf.only")}</h3>
        <Toggles label={t("shelf.only")}>
          {ONLY.map((only) => {
            const on = choice.only.includes(only);
            return <Toggle key={only} icon={ICON[only]} on={on} onClick={() => onChange({ only: on ? without(choice.only, only) : [...choice.only, only] })}>{t(`shelf.only.${only}`)}</Toggle>;
          })}
        </Toggles>
      </section>
      <section className="shelf__group">
        <h3>{t("tags.title")}</h3>
        {tags.length > 0 && (
          <Toggles label={t("tags.title")}>
            {tags.map((tag) => {
              const on = choice.tags.includes(tag.id);
              return <Toggle key={tag.id} on={on} onClick={() => onChange({ tags: on ? without(choice.tags, tag.id) : [...choice.tags, tag.id] })}><bdi>{tag.name}</bdi></Toggle>;
            })}
          </Toggles>
        )}
        {data !== null && <Button variant="ghost" icon="tag" onClick={onTags}>{t(tags.length > 0 ? "tags.manage" : "tags.create")}</Button>}
      </section>
    </Sheet>
  );
}

/** Which filters are on, where they can be seen: a shelf that hides works says so, and each goes with one press. */
export function Chosen({ choice, onChange }: { choice: Choice; onChange: (next: Partial<Choice>) => void }) {
  const { t } = useI18n();
  const { data } = useResource<{ tags: Tag[] }>("/api/tags", undefined, { skip: choice.tags.length === 0 });
  const chip = (key: string, label: string, next: Partial<Choice>) => (
    <button key={key} type="button" className="chip" aria-label={t("shelf.filter.drop", { name: label })} onClick={() => onChange(next)}>
      <bdi>{label}</bdi><Icon name="close" size={16} />
    </button>
  );
  return (
    <div className="shelf__chosen" role="group" aria-label={t("shelf.filter.on")}>
      {choice.only.map((only) => chip(only, t(`shelf.only.${only}`), { only: without(choice.only, only) }))}
      {/* A tag deleted since, or one whose name is still on its way, is a filter all the same. */}
      {choice.tags.map((id) => chip(id, data?.tags.find((tag) => tag.id === id)?.name ?? t("tags.one"), { tags: without(choice.tags, id) }))}
      <Button variant="ghost" onClick={() => onChange({ only: [], tags: [] })}>{t("shelf.filterClear")}</Button>
    </div>
  );
}
