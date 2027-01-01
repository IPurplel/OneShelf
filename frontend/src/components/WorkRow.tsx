import { Children, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { useI18n } from "@/i18n/i18n";
import { IconButton } from "./Button";
import type { CardWork } from "./WorkCard";
import { Cover } from "./Cover";
import { Ledge } from "./Ledge";
import { forwardKey } from "./tabKeyboard";

/**
 * One shelf that goes on sideways: by touch, by a sideways or Shift wheel, with the arrow keys from card to card, and
 * with two buttons that are there only while something is out of sight. The plain wheel keeps scrolling the page.
 * `to` leads to all of them. `lead` is a `WorkLead` that stands first, larger than the rest.
 */
export function WorkRow({ title, head, to, allLabel, lead, children }: {
  title: string;
  /** Stands above the shelf where its name would; the name is then only said. */
  head?: ReactNode;
  to?: string;
  /** What the link says when "All" is not enough. */
  allLabel?: string;
  lead?: ReactNode; children?: ReactNode;
}) {
  const { t, direction } = useI18n();
  const heading = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState({ before: false, after: false });

  const look = useCallback(() => {
    const box = scroller.current;
    if (box === null) return;
    // From right to left the browser counts down from zero.
    const gone = Math.abs(box.scrollLeft), room = box.scrollWidth - box.clientWidth;
    setHidden((was) => {
      const now = { before: gone > 1, after: gone < room - 1 };
      return was.before === now.before && was.after === now.after ? was : now;
    });
  }, []);
  useEffect(() => {
    look();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(look);
    observer.observe(scroller.current!);
    observer.observe(scroller.current!.firstElementChild!);
    return () => observer.disconnect();
  }, [look]);

  const step = (towards: 1 | -1) => {
    const box = scroller.current!;
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollBy({ left: towards * (direction === "rtl" ? -1 : 1) * box.clientWidth * 0.85, behavior: calm ? "auto" : "smooth" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const links = [...event.currentTarget.querySelectorAll<HTMLElement>(".workcard__open")];
    const at = links.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    links[at + (event.key === forwardKey(event.currentTarget) ? 1 : -1)]?.focus();
  };

  return (
    <section className="workrow" aria-labelledby={heading}>
      <div className="workrow__head">
        {head}
        <h2 id={heading} className={head ? "visually-hidden" : undefined}><bdi>{title}</bdi></h2>
        {to && <Link className="workrow__all" to={to} aria-label={allLabel ? undefined : t("row.allOf", { title })}>{allLabel ?? t("row.all")}</Link>}
        {(hidden.before || hidden.after) && (
          <div className="workrow__steps">
            <IconButton icon="chevronStart" label={t("row.back")} aria-disabled={!hidden.before || undefined} onClick={() => step(-1)} />
            <IconButton icon="chevronEnd" label={t("row.on")} aria-disabled={!hidden.after || undefined} onClick={() => step(1)} />
          </div>
        )}
      </div>
      <div ref={scroller} className="workrow__scroll" onScroll={look}>
        <ul className="workrow__list" role="list" aria-labelledby={heading} onKeyDown={onKeyDown}>
          {lead && <li className="workrow__item workrow__item--lead">{lead}</li>}
          {Children.map(children, (card) => card && <li className="workrow__item">{card}</li>)}
        </ul>
      </div>
    </section>
  );
}

/** The work you are in, first on its shelf: a large cover, where you are in words, and the button that goes on. */
export function WorkLead({ work, line, children }: { work: CardWork; line: ReactNode; children: ReactNode }) {
  return (
    <article className="worklead">
      <span className="workcard__stand">
        <Cover url={work.cover_url} title={work.title} width={216} />
        <Ledge read={work.fraction} />
      </span>
      <div className="worklead__text">
        <h3 className="worklead__title" title={work.title}>
          {work.work_id ? <Link to={`/works/${work.work_id}`}><bdi>{work.title}</bdi></Link> : <bdi>{work.title}</bdi>}
        </h3>
        <p className="worklead__line">{line}</p>
        {children}
      </div>
    </article>
  );
}
