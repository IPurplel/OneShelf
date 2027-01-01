import { Children, type ReactNode } from "react";

import { useI18n } from "@/i18n/i18n";
import type { StringKey } from "@/i18n/strings";
import type { WorkView } from "@/lib/workView";
import { IconButton } from "./Button";
import type { IconName } from "./Icon";
import { Ledge } from "./Ledge";

/**
 * Works on shelves: seven in a row on a desk, three on a phone. Every cell has its final size before its cover or even
 * its words arrive, and what is off screen costs nothing to draw, so hundreds of works scroll as easily as ten.
 * Put `WorkCard`s with a `key` inside.
 */
export function WorkGrid({ view = "covers", label, children }: { view?: WorkView; label: string; children: ReactNode }) {
  return (
    <div className="workgrid" data-view={view}>
      <ul className="workgrid__list" role="list" aria-label={label}>
        {Children.map(children, (card) => card && <li className="workgrid__cell">{card}</li>)}
      </ul>
    </div>
  );
}

const waiting = (
  <span className="workcard">
    <span className="workcard__stand"><span className="cover" /><Ledge /></span>
    <span className="workcard__text"><span className="skeleton__bar" /><span className="skeleton__bar" /></span>
  </span>
);

/** The same shelves before the works are known. */
export function WorkGridSkeleton({ view = "covers", count = 14 }: { view?: WorkView; count?: number }) {
  const { t } = useI18n();
  return (
    <div className="workgrid is-loading" data-view={view} role="status">
      <span className="visually-hidden">{t("state.loading")}</span>
      <div className="workgrid__list" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => <div key={index} className="workgrid__cell">{waiting}</div>)}
      </div>
    </div>
  );
}

export function WorkRowSkeleton({ count = 8 }: { count?: number }) {
  const { t } = useI18n();
  return (
    <div className="workrow is-loading" role="status">
      <span className="visually-hidden">{t("state.loading")}</span>
      <div className="workrow__head" aria-hidden="true"><span className="skeleton__bar workrow__titlebar" /></div>
      <div className="workrow__scroll workrow__scroll--still" aria-hidden="true">
        <div className="workrow__list">
          {Array.from({ length: count }, (_, index) => <div key={index} className="workrow__item">{waiting}</div>)}
        </div>
      </div>
    </div>
  );
}

const VIEWS: readonly { id: WorkView; icon: IconName; label: StringKey }[] = [
  { id: "covers", icon: "grid", label: "view.covers" },
  { id: "large", icon: "large", label: "view.large" },
  { id: "list", icon: "list", label: "view.list" },
];

/** Covers, large covers or a list. Keep the choice with `useWorkView`. */
export function ViewPicker({ view, onChange }: { view: WorkView; onChange: (view: WorkView) => void }) {
  const { t } = useI18n();
  return (
    <div className="viewpicker" role="group" aria-label={t("view.label")}>
      {VIEWS.map(({ id, icon, label }) =>
        <IconButton key={id} icon={icon} size={20} label={t(label)} aria-pressed={view === id} onClick={() => onChange(id)} />)}
    </div>
  );
}
