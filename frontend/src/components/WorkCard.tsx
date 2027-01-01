import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type MouseEvent } from "react";
import { Link } from "react-router-dom";

import { languageName } from "@/i18n/language";
import { useI18n } from "@/i18n/i18n";
import { typeLabel } from "@/lib/contentType";
import { Cover } from "./Cover";
import { IconButton } from "./Button";
import { Ledge } from "./Ledge";
import { Menu, type MenuEntry } from "./Menu";

export type CardWork = {
  work_id: string | null;
  title: string;
  cover_url?: string | null;
  content_type?: string | null;
  /** How far it has been read, 0 to 1. */
  fraction?: number | null;
  /** Listings per language; the keys are its languages. */
  availability?: Record<string, number>;
};

/** The one line a card says when its page has nothing better: how far it is read, or what it is and in which language. */
export function useCardLine(): (work: CardWork) => string {
  const { t, tn, language, percent } = useI18n();
  return (work) => {
    if (work.fraction && work.fraction >= 1) return t("card.finished");
    if (work.fraction) return t("card.read", { percent: percent(work.fraction) });
    // A source that does not say a work's language says nothing worth a line.
    const languages = Object.keys(work.availability ?? {}).filter((code) => code !== "und");
    const kind = work.content_type ? typeLabel(work.content_type, t) : "";
    const spoken = languages.length === 1 ? languageName(languages[0]!, language) : languages.length > 1 ? tn("card.languages", languages.length) : "";
    return kind && spoken ? t("card.kindLanguage", { kind, language: spoken }) : kind || spoken;
  };
}

const HOLD_MS = 450;
const MOVED = 10;

/** A long press, where there is no pointer to hover with. The tap that ends it must not also open the work. */
function useHold(onHold: () => void, enabled: boolean) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const from = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const stop = () => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => stop, []);
  if (!enabled) return {};
  return {
    onPointerDown: (event: PointerEvent) => {
      held.current = false;
      if (event.pointerType === "mouse") return;
      from.current = { x: event.clientX, y: event.clientY };
      stop();
      timer.current = setTimeout(() => { held.current = true; onHold(); }, HOLD_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > MOVED) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,                       // the page began to scroll
    // The browser's own menu for a held link; a right click with a mouse keeps it.
    onContextMenu: (event: MouseEvent) => { if (timer.current !== null || held.current) event.preventDefault(); },
    onClickCapture: (event: MouseEvent) => {
      if (!held.current) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * One work: its cover on the ledge, its title, one useful line. The whole card is the link (or the button `onOpen`, for
 * a result that is not a work yet); everything else it can do is in `menu`, behind the button or a long press.
 */
export function WorkCard({ work, line, fresh = 0, menu, onOpen, busy = false, problem, status, chosen, onChoose }: {
  work: CardWork;
  /** Replaces the line under the title, where the page knows something more useful. */
  line?: ReactNode;
  /** How many new chapters, for the flag on the cover. */
  fresh?: number;
  menu?: readonly MenuEntry[];
  onOpen?: () => void;
  busy?: boolean;
  /** What went wrong with this one, in place of the line. */
  problem?: string | null;
  /** What just happened to it ("Added to downloads"), said politely in place of the line. */
  status?: string | null;
  /** With `onChoose` the card is a checkbox: for doing one thing to several works. */
  chosen?: boolean;
  onChoose?: (chosen: boolean) => void;
}) {
  const { t, tn } = useI18n();
  const cardLine = useCardLine();
  const more = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const choosing = onChoose !== undefined;
  const hasMenu = !choosing && menu !== undefined && menu.length > 0;
  const hold = useHold(() => setMenuOpen(true), hasMenu);

  // In its own direction, so that what does not fit is cut off at its end; styles/works.css keeps it on the card's side.
  const title = { title: work.title, dir: "auto" } as const;
  const name = work.title;
  const words = { ...title, className: "workcard__title workcard__open" };
  const inside = <>
    <span className="workcard__stand">
      <Cover url={work.cover_url} title={work.title} />
      {fresh > 0 && <span className="workcard__new">{tn("card.new", fresh)}</span>}
      <Ledge read={work.fraction} />
    </span>
    <span className="workcard__text">
      {choosing ? <span {...title} className="workcard__title">{name}</span>
        : work.work_id ? <Link {...words} to={`/works/${work.work_id}`}>{name}</Link>
        : onOpen ? <button type="button" {...words} aria-disabled={busy || undefined} onClick={() => { if (!busy) onOpen(); }}>{name}</button>
        : <span {...title} className="workcard__title">{name}</span>}
      {problem ? <span className="workcard__line workcard__line--wrap workcard__line--problem" role="alert">{problem}</span>
        : status ? <span className="workcard__line workcard__line--wrap" role="status">{status}</span>
        : <span className="workcard__line">{line ?? cardLine(work)}</span>}
    </span>
  </>;

  if (choosing) {
    return (
      <label className={chosen ? "workcard workcard--choosing workcard--chosen" : "workcard workcard--choosing"}>
        {inside}
        <input type="checkbox" className="workcard__check" aria-label={work.title} checked={chosen ?? false}
               onChange={(event) => onChoose(event.target.checked)} />
      </label>
    );
  }
  return (
    <article className="workcard" aria-busy={busy || undefined} {...hold}>
      {inside}
      {hasMenu && <>
        <IconButton ref={more} icon="more" size={20} className="workcard__menu" label={t("card.more", { title: work.title })}
                    aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)} />
        {menuOpen && <Menu title={work.title} entries={menu} anchor={more.current!} onClose={() => setMenuOpen(false)} />}
      </>}
    </article>
  );
}
