import { type ReactNode, useEffect, useRef } from "react";

import type { WorkDetails } from "@/api/types";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/i18n/i18n";
import { typeLabel } from "@/lib/contentType";
import { WorkNotes } from "./WorkNotes";
import { WorkTags } from "./WorkTags";

/** What is nice to know or rarely needed, off the page: sources, facts, tags, and what you think of it. */
export function MoreAbout({ data, at, sources, onClose }: { data: WorkDetails; at: "top" | "sources"; sources: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  const { work } = data;
  const kind = work.content_type === null ? "" : typeLabel(work.content_type, t);
  const wanted = useRef<HTMLElement>(null);
  useEffect(() => { if (at === "sources") wanted.current?.scrollIntoView?.({ block: "start" }); }, [at]);
  return (
    <Sheet title={t("work.about.title")} onClose={onClose}>
      <section className="about">
        <dl className="details">
          <dt>{t("work.about.name")}</dt><dd dir="auto">{work.title}</dd>
          {work.original_title && <><dt>{t("work.about.original")}</dt><dd dir="auto">{work.original_title}</dd></>}
          {work.aliases.length > 0 && <><dt>{t("work.detail.aliases")}</dt><dd><ul>{work.aliases.map((alias) => <li key={alias} dir="auto">{alias}</li>)}</ul></dd></>}
          {work.creator && <><dt>{t("work.detail.creator")}</dt><dd dir="auto">{work.creator}</dd></>}
          {kind !== "" && <><dt>{t("work.detail.type")}</dt><dd>{kind}</dd></>}
        </dl>
      </section>
      <section className="about" ref={wanted}><h3>{t("work.about.sources")}</h3>{sources}</section>
      <section className="about"><h3>{t("tags.title")}</h3><WorkTags workId={work.id} /></section>
      <section className="about"><h3>{t("notes.title")}</h3><WorkNotes workId={work.id} /></section>
    </Sheet>
  );
}
