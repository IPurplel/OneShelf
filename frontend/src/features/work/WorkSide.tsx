import { type ReactNode, useEffect, useRef, useState } from "react";

import { useAccounts } from "@/app/accounts";
import { Button, LinkButton } from "@/components/Button";
import { Cover } from "@/components/Cover";
import { Icon, type IconName } from "@/components/Icon";
import { Ledge } from "@/components/Ledge";
import { Menu, type MenuEntry } from "@/components/Menu";
import { Sheet } from "@/components/Sheet";
import { Switch } from "@/components/Switch";
import { chapterIntent } from "@/features/reader/chapterIntent";
import { readerLink } from "@/features/reader/links";
import { useI18n } from "@/i18n/i18n";
import type { Track, Unit, WorkDetails } from "@/api/types";
import { coverNow } from "@/lib/cover";
import { useChapterName } from "./chapterName";
import { archivedTrack, downloadable, listingOnly, sourceLabel } from "./tracks";
import type { BulkDownload } from "./useBulkDownload";
import type { WorkActions } from "./useWorkActions";

/** How many more chapters "the next ones" are. */
const NEXT = 10;

/** One of the few things to do with a work: a drawing with its word under it. */
function Tile({ icon, word, name, on, opens, disabled, onPress }: {
  icon: IconName; word: string;
  /** What it does, when the word alone does not say it. */
  name?: string;
  on?: boolean; opens?: "menu" | "dialog"; disabled?: boolean; onPress: (button: HTMLButtonElement) => void;
}) {
  return (
    <button type="button" className="tile" aria-pressed={on} aria-haspopup={opens} aria-label={name} title={name} disabled={disabled}
            onClick={(event) => onPress(event.currentTarget)}>
      <Icon name={icon} size={20} /><span>{word}</span>
    </button>
  );
}

/** The one thing most people come for. Passed by on a phone, it waits above the tabs. */
function ReadButton({ children }: { children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setPassed(!entry!.isIntersecting && entry!.boundingClientRect.top < 0),
                                              { rootMargin: "-58px 0px 0px" });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);
  return <>
    <div ref={place} className="work__read" {...chapterIntent}>{children}</div>
    {passed && <div className="work__readbar" {...chapterIntent}>{children}</div>}
  </>;
}

export function WorkSide({ data, track, single, actions, bulk, onChoose, onShelves, onExport, onMerge }: {
  data: WorkDetails; track: Track | null;
  /** A work that is one file: it has no chapters to speak of. */
  single: Unit | null;
  actions: WorkActions; bulk: BulkDownload;
  onChoose: () => void; onShelves: () => void; onExport: () => void; onMerge: () => void;
}) {
  const { t, tn } = useI18n();
  const { account } = useAccounts();
  const names = useChapterName();
  const [menu, setMenu] = useState<{ of: "download" | "more"; anchor: HTMLElement } | null>(null);
  const [notices, setNotices] = useState(false);
  const { work, units } = data;
  const unit = units.find((each) => each.id === data.continue_unit_id);
  const begun = units.some((each) => each.read_state !== "unread");
  const share = units.length === 0 ? 0 : units.reduce((sum, each) => sum + (each.read_state === "read" ? 1 : each.read_state === "partial" ? each.fraction : 0), 0) / units.length;

  const verb = unit?.read_state === "read" ? "again" : begun ? "continue" : "start";
  const number = single === null ? unit?.number ?? null : null;
  const go = number === null ? t(`work.go.${verb}`) : t(`work.go.${verb}Chapter`, { number: names.digits(number) });

  const fetchable = downloadable(track);
  const saved = units.filter((each) => each.downloaded).length;
  const coming = units.some((each) => each.download_state === "queued" || each.download_state === "downloading" || bulk.requested.has(each.id));
  const from = Math.max(0, units.findIndex((each) => each.id === data.continue_unit_id));
  const next = bulk.eligible.filter((each) => units.indexOf(each) >= from).slice(0, NEXT);
  const downloads: MenuEntry[] = [
    { label: bulk.eligible.length === 0 ? t("work.download.none") : tn("work.download.all", bulk.eligible.length), icon: "downloads",
      disabled: bulk.eligible.length === 0, onSelect: () => void bulk.queue(bulk.eligible) },
    ...(next.length > 1 && next.length < bulk.eligible.length
      ? [{ label: tn("work.download.next", next.length), icon: "chevronEnd" as const, onSelect: () => void bulk.queue(next) }] : []),
    { label: t("work.download.choose"), icon: "check", onSelect: onChoose },
    ...(actions.following ? ["rule" as const, { label: t("work.notify.download"), icon: "bell" as const,
      note: t(actions.autoDownload ? "work.on" : "work.off"), onSelect: () => actions.setAutoDownload(!actions.autoDownload) }] : []),
    ...(coming ? ["rule" as const, { label: t("work.download.see"), icon: "clock" as const, to: "/downloads" }] : []),
  ];
  const more: MenuEntry[] = [
    { label: t("shelves.addTo"), icon: "shelf", onSelect: onShelves },
    { label: t(actions.favorite ? "work.favorite.remove" : "work.favorite.add"), icon: "star", onSelect: () => actions.setFavorite(!actions.favorite) },
    { label: t(actions.pinned ? "work.pin.remove" : "work.pin.add"), icon: "pin", onSelect: () => actions.setPinned(!actions.pinned) },
    { label: t(actions.completed ? "work.finished.undo" : "work.finished.mark"), icon: "check", onSelect: () => actions.setCompleted(!actions.completed) },
    ...(account.is_manager ? ["rule" as const, { label: t("export.open"), icon: "folderUp" as const, onSelect: onExport },
      { label: t("work.merge.open"), icon: "book" as const, onSelect: onMerge }] : []),
    ...(actions.onShelf || (saved > 0 && account.is_manager) ? ["rule" as const] : []),
    ...(saved > 0 && account.is_manager ? [{ label: t("files.delete.workAction"), icon: "trash" as const, danger: true, onSelect: actions.deleteDownloads }] : []),
    ...(actions.onShelf ? [{ label: t("shelf.remove.action"), icon: "close" as const, danger: true, onSelect: () => actions.setOnShelf(false) }] : []),
  ];

  // A work with one file has one answer; many chapters have a few.
  const failed = single?.download_state === "failed" && !coming;
  const whole = units.length > 0 && saved === units.length;
  const openMenu = (of: "download" | "more") => (anchor: HTMLElement) => setMenu(menu === null ? { of, anchor } : null);
  const nothingToFetch = single !== null && (whole || coming);

  return (
    <div className="work__side">
      <div className="work__cover">
        <Cover url={data.cover_url && coverNow(data.cover_url)} title={work.title} width={280} />
        <Ledge read={actions.completed ? 1 : share} />
      </div>
      <div className="work__do">
        {track !== null && listingOnly(track) ? track.listing_url && (
          <ReadButton>
            <a className="button button--primary button--large button--wide" href={track.listing_url} target="_blank" rel="noopener noreferrer">
              {t("work.openOnSource", { source: sourceLabel(track) })}
            </a>
          </ReadButton>
        ) : unit !== undefined && (
          <ReadButton>
            <LinkButton variant="primary" large wide icon="read" to={readerLink(unit.id, work.id, data.selected_track_id)}>{go}</LinkButton>
          </ReadButton>
        )}
        <div className="work__tiles">
          <Tile icon={actions.onShelf ? "check" : "plus"} on={actions.onShelf} word={t(actions.onShelf ? "work.shelf.on" : "work.shelf.add")}
                onPress={() => actions.setOnShelf(!actions.onShelf)} />
          {track !== null && track.kind !== "local" && (
            <Tile icon="bell" on={actions.following} word={t(actions.following ? "work.notify.on" : "work.notify.off")}
                  name={t(actions.following ? "work.notify.on.name" : "work.notify.off.name")} opens={actions.following ? "dialog" : undefined}
                  disabled={archivedTrack(track) && !actions.following}
                  onPress={() => { if (actions.following) setNotices(true); else actions.setFollowing(true); }} />
          )}
          {fetchable && units.length > 0 && (
            <Tile icon={whole ? "check" : coming ? "clock" : "downloads"} on={whole || undefined} disabled={nothingToFetch} opens={single === null ? "menu" : undefined}
                  word={t(whole ? "work.downloaded" : coming ? "work.downloading" : failed ? "work.download.again" : "work.download")}
                  onPress={single !== null ? () => void bulk.queue([single]) : openMenu("download")} />
          )}
          <Tile icon="more" word={t("nav.more")} name={t("card.more", { title: work.title })} opens="menu" onPress={openMenu("more")} />
        </div>
      </div>
      {menu !== null && <Menu title={menu.of === "download" ? t("work.download") : t("nav.more")} entries={menu.of === "download" ? downloads : more}
                              foot={menu.of === "download" ? t("work.download.kept") : undefined} anchor={menu.anchor} onClose={() => setMenu(null)} />}
      {notices && (
        <Sheet title={t("work.notify.title")} place="centre" onClose={() => setNotices(false)} foot={<Button wide onClick={() => setNotices(false)}>{t("work.done")}</Button>}>
          <Switch label={t("work.notify.tell")} hint={t("work.notify.tellHint")} on={actions.following} onChange={actions.setFollowing} />
          {fetchable && <Switch label={t("work.notify.download")} hint={t("work.notify.downloadHint")} on={actions.autoDownload} disabled={!actions.following} onChange={actions.setAutoDownload} />}
        </Sheet>
      )}
    </div>
  );
}
