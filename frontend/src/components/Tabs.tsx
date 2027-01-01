import { useLayoutEffect, useRef, type ReactNode } from "react";

import { Icon, type IconName } from "./Icon";
import { handleTabKeys } from "./tabKeyboard";
import { useI18n } from "@/i18n/i18n";

export type Tab<Id extends string = string> = { id: Id; label: string; count?: number; icon?: IconName };

/**
 * Views of one thing: one stop for Tab, arrow keys inside. Too many for the width scroll, and the chosen one is
 * brought into sight. Pair it with a `TabPanel` of the same `id`.
 */
export function Tabs<Id extends string>({ id, label, tabs, value, onChange, vertical = false }: {
  id: string; label: string; tabs: readonly Tab<Id>[]; value: Id; onChange: (next: Id) => void; vertical?: boolean;
}) {
  const { number } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = list.current!;
    const chosen = bar.querySelector<HTMLElement>('[aria-selected="true"]');
    if (chosen === null || bar.scrollWidth <= bar.clientWidth) return;
    // Only the bar moves: scrollIntoView would also move the page under the finger.
    const inside = chosen.getBoundingClientRect(), frame = bar.getBoundingClientRect();
    bar.scrollLeft += inside.left + inside.width / 2 - (frame.left + frame.width / 2);
    // The counts come later and push the chosen one along.
  }, [value, tabs.map((tab) => tab.count).join()]);
  return (
    <div ref={list} className={vertical ? "tabs tabs--vertical" : "tabs"} role="tablist" aria-label={label}
         aria-orientation={vertical ? "vertical" : undefined} onKeyDown={handleTabKeys}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" className="tabs__tab" id={`${id}-${tab.id}`} aria-controls={`${id}-panel`}
                aria-selected={tab.id === value} tabIndex={tab.id === value ? 0 : -1} onClick={() => onChange(tab.id)}>
          {tab.icon && <Icon name={tab.icon} size={20} />}{tab.label}
          {tab.count !== undefined && <span className="tabs__count">{number(tab.count)}</span>}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, value, children, className }: { id: string; value: string; children: ReactNode; className?: string }) {
  return <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`} className={className}>{children}</div>;
}
