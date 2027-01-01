import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { IconButton } from "./Button";
import { Icon, type IconName } from "./Icon";
import { Sheet } from "./Sheet";

export type MenuItem = {
  label: string;
  /** When the label is in another language than the page. */
  lang?: string;
  icon?: IconName;
  /** A place to go, or … */
  to?: string;
  /** … something to do. Runs after the menu has closed and given the focus back. */
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A short word at the end: what it is now. */
  note?: string;
};
/** `"rule"` draws a line between two groups. */
export type MenuEntry = MenuItem | "rule";

const MARGIN = 8;

/** Under its button and inside the screen; above it when there is no room below. */
function place(menu: HTMLElement, anchor: HTMLElement) {
  const at = anchor.getBoundingClientRect(), { width, height } = menu.getBoundingClientRect();
  const rtl = getComputedStyle(anchor).direction === "rtl";
  const left = rtl ? at.left : at.right - width;
  const below = at.bottom + 6;
  const top = below + height <= window.innerHeight - MARGIN ? below : at.top - 6 - height;
  menu.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))}px`;
  menu.style.top = `${Math.max(MARGIN, top)}px`;
}

type MenuProps = { title: string; entries: readonly MenuEntry[]; /** Something to know before choosing. */ foot?: string; onClose: () => void };

function Entries({ title, entries, foot, onClose }: MenuProps) {
  const footId = useId();
  const list = useRef<HTMLDivElement>(null);
  // After the surface around it has settled the focus: the first thing to choose is where the keys start.
  useEffect(() => { list.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true }); }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    const items = [...list.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (to !== null) { event.preventDefault(); items[to]?.focus(); }
    // One stop for Tab, as the pattern asks: it leaves the menu.
    else if (event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(); }
  };
  // One of them can be reached with Tab: without it a long menu in a low sheet is a box that scrolls and holds no stop.
  const first = entries.findIndex((entry) => entry !== "rule" && !entry.disabled);
  return <>
    <div ref={list} role="menu" aria-label={title} aria-describedby={foot && footId} className="menu" onKeyDown={onKeyDown}>
      {entries.map((entry, index) => {
        if (entry === "rule") return <div key={index} role="separator" className="menu__rule" />;
        const inside = <>{entry.icon && <Icon name={entry.icon} size={20} />}<span lang={entry.lang}>{entry.label}</span>{entry.note && <span className="menu__note">{entry.note}</span>}</>;
        const shared = { role: "menuitem", tabIndex: index === first ? 0 : -1, className: entry.danger ? "menu__item menu__item--danger" : "menu__item" };
        return entry.to !== undefined
          ? <Link key={index} {...shared} to={entry.to} onClick={onClose}>{inside}</Link>
          : <button key={index} {...shared} type="button" disabled={entry.disabled}
                    onClick={() => { onClose(); entry.onSelect?.(); }}>{inside}</button>;
      })}
    </div>
    {foot && <p id={footId} className="menu__foot">{foot}</p>}
  </>;
}

/** Floats beside its button in the browser's top layer, so no scrolling box around it can cut it off. */
function Floating({ anchor, ...props }: MenuProps & { anchor: HTMLElement }) {
  const { onClose } = props;
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    const menu = box.current!;
    menu.showPopover?.();
    place(menu, anchor);
    const away = (event: Event) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !anchor.contains(target)) close.current();
    };
    const resized = () => close.current();
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", resized);
      // Back to the button, unless the person has already gone to something else.
      if (menu.contains(document.activeElement) || document.activeElement === document.body) anchor.focus({ preventScroll: true });
    };
  }, [anchor]);
  return (
    <div ref={box} popover="manual" className="menubox" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>
      <Entries {...props} />
    </div>
  );
}

/** The actions of one thing: beside its button on a desk, from below in the hand. `anchor` is what opened it. */
export function Menu(props: MenuProps & { anchor: HTMLElement }) {
  const phone = useMediaQuery(MOBILE_QUERY);
  if (!phone) return <Floating {...props} />;
  return <Sheet title={props.title} place="centre" onClose={props.onClose}><Entries title={props.title} entries={props.entries} foot={props.foot} onClose={props.onClose} /></Sheet>;
}

/** The button with three dots and its menu. `label` names the thing too: "More for Dune". */
export function MenuButton({ label, title, entries, icon = "more", className }: {
  label: string; title: string; entries: readonly MenuEntry[]; icon?: IconName; className?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return <>
    <IconButton icon={icon} label={label} className={className} aria-haspopup="menu" aria-expanded={anchor !== null}
                onClick={(event) => setAnchor(anchor === null ? event.currentTarget : null)} />
    {anchor && <Menu title={title} entries={entries} anchor={anchor} onClose={() => setAnchor(null)} />}
  </>;
}
