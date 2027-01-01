import { memo } from "react";

import { Icon } from "@/components/Icon";
import { useCardLine, WorkCard } from "@/components/WorkCard";
import type { MenuEntry } from "@/components/Menu";
import { readerLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import { bytes, isolate } from "@/lib/format";
import { usePlaceLine } from "@/lib/place";
import { useSince } from "@/lib/since";
import type { WorkView } from "@/lib/workView";
import type { Act } from "./acts";
import { type Entry, isFinished, isStarted } from "./choice";

/** One work on the shelf: where you are in it, its new chapters, and everything that can be done with it in its menu. */
export const ShelfCard = memo(function ShelfCard({ entry, view, when, size, chosen, mayDelete, onChoose, onAct }: {
  entry: Entry;
  view: WorkView;
  /** Say since when its newest chapter is there instead of where you are. */
  when: boolean;
  /** Say also how much room its files take. */
  size: boolean;
  /** Set while several are being chosen. */
  chosen?: boolean;
  mayDelete: boolean;
  onChoose: (next: (chosen: ReadonlySet<string> | null) => ReadonlySet<string>) => void;
  onAct: (act: Act) => void;
}) {
  const { t } = useI18n();
  const cardLine = useCardLine(), placeLine = usePlaceLine(), since = useSince();
  const work = { work_id: entry.work_id, title: entry.title, cover_url: entry.cover_url, content_type: entry.content_type, fraction: entry.read_fraction };
  const started = isStarted(entry), finished = isFinished(entry);
  const fresh = entry.new_chapters ?? 0, kept = entry.total_bytes > 0;

  const where = when && entry.newest_chapter_at ? since(entry.newest_chapter_at)
    : finished ? t("card.finished")
    : started ? placeLine(entry.place, { brief: view !== "list" }) ?? (entry.read_fraction > 0 ? cardLine(work) : t("shelf.line.begun"))
    : t("shelf.line.unread");
  // A cover has room for one of the two.
  const room = size && kept ? isolate(bytes(entry.total_bytes)) : null;
  const words = room === null ? where : view === "list" ? t("card.and", { first: where, second: room }) : room;
  // It stands first whatever the order is: so it says why.
  const line = entry.is_pinned ? <><Icon name="pin" size={14} /><span className="visually-hidden">{t("shelf.only.pinned")}</span> {words}</> : words;

  const act = (kind: Act["kind"]) => () => onAct({ kind, entry });
  const seen: MenuEntry[] = fresh > 0 ? [{ label: t("home.seen"), icon: "check", onSelect: act("seen") }] : [];
  const menu: MenuEntry[] = entry.offShelf ? [...seen, { label: t("shelf.act.add"), icon: "plus", onSelect: act("add") }] : [
    ...(started && !finished && entry.place ? [{ label: t("home.continue"), icon: "read", to: readerLink(entry.place.unit_id, entry.work_id, entry.place.track_id) } as const] : []),
    ...seen,
    { label: t(entry.is_favorite ? "shelf.act.unfavorite" : "shelf.act.favorite"), icon: "star", onSelect: act("favorite") },
    { label: t(entry.is_pinned ? "shelf.act.unpin" : "shelf.act.pin"), icon: "pin", onSelect: act("pin") },
    { label: t(entry.completed_at ? "shelf.act.unfinish" : "shelf.act.finish"), icon: "clock", onSelect: act("finish") },
    { label: t("shelves.addTo"), icon: "shelf", onSelect: act("shelves") },
    "rule",
    ...(mayDelete && (entry.downloaded_units ?? 0) > 0 ? [{ label: t("files.delete.workAction"), icon: "trash", danger: true, onSelect: act("deleteFiles") } as const] : []),
    { label: t("shelf.remove.action"), icon: "close", onSelect: act("remove") },
  ];
  return (
    <WorkCard work={work} line={line} fresh={fresh} menu={menu} chosen={chosen}
              onChoose={chosen === undefined ? undefined : (on) => onChoose((before) => {
                const next = new Set(before);
                if (on) next.add(entry.work_id); else next.delete(entry.work_id);
                return next;
              })} />
  );
});
