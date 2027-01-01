import { type ReactNode, useEffect } from "react";
import { Link, Navigate, useParams } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { usePageTitle } from "@/app/pageTitle";
import { MOBILE_QUERY, useMediaQuery } from "@/app/useMediaQuery";
import { Icon, type IconName } from "@/components/Icon";
import { BackupPanel } from "@/features/backup/BackupPanel";
import { GeneratorPanel } from "@/features/generator/GeneratorPanel";
import { BackToMe } from "@/features/me/BackToMe";
import { RemotePanel } from "@/features/remote/RemotePanel";
import { ImportPanel } from "@/features/storage/ImportPanel";
import { StoragePanel } from "@/features/storage/StoragePanel";
import { useI18n } from "@/i18n/i18n";
import { DiagnosticsPanel, NetworksPanel } from "./AdvancedSettingsPanel";
import { FetchingPanel, WhileReadingPanel } from "./DownloadSettingsPanel";
import { LookPanel } from "./LookPanel";
import { NotificationSettingsPanel } from "./NotificationSettingsPanel";
import { ReaderSettingsPanel } from "./ReaderSettingsPanel";
import "./settings.css";

type Group = {
  id: "general" | "reader" | "notifications" | "downloads" | "sources" | "backup" | "remote" | "advanced";
  icon: IconName;
  /** About the whole household, so only an account manager sees it. */
  household?: true;
  /** A place of its own, which the list only leads to. */
  to?: string;
  panels?: (manager: boolean) => ReactNode;
};

const GROUPS: readonly Group[] = [
  { id: "general", icon: "language", panels: () => <LookPanel /> },
  { id: "reader", icon: "read", panels: () => <ReaderSettingsPanel /> },
  { id: "notifications", icon: "bell", panels: () => <NotificationSettingsPanel /> },
  { id: "downloads", icon: "downloads", panels: (manager) => <><WhileReadingPanel />{manager && <StoragePanel />}<ImportPanel />{manager && <FetchingPanel />}</> },
  { id: "sources", icon: "sources", household: true, to: "/sources" },
  { id: "backup", icon: "backup", household: true, panels: () => <BackupPanel /> },
  { id: "remote", icon: "devices", household: true, panels: () => <RemotePanel /> },
  { id: "advanced", icon: "sliders", household: true, panels: () => <><NetworksPanel /><DiagnosticsPanel /><GeneratorPanel /></> },
];

/** Where the sections of before are now: their addresses stand in bookmarks and in older notices. */
const MOVED: Record<string, string> = { storage: "/settings/downloads#storage", sources: "/sources", developer: "/settings/advanced#generator" };

/**
 * Settings, grouped by what a person wants. On a desk the groups stand beside what they hold; in the hand they are a list,
 * and each opens as a page of its own.
 */
export function SettingsScreen() {
  const { section } = useParams();
  const { t } = useI18n();
  const { account } = useAccounts();
  const phone = useMediaQuery(MOBILE_QUERY);
  const groups = GROUPS.filter((group) => account.is_manager || !group.household);
  const open = groups.find((group) => group.id === section && group.panels) ?? (phone && section === undefined ? undefined : groups[0]);
  usePageTitle(open && t(`settings.${open.id}`));
  useJumpTo(open?.id);

  if (section !== undefined && MOVED[section] && (account.is_manager || section === "storage")) return <Navigate to={MOVED[section]} replace />;
  const list = (
    <ul className="links settings__groups">
      {groups.map(({ id, icon, to }) => (
        <li key={id}>
          <Link className="links__link" to={to ?? `/settings/${id}`} aria-current={id === open?.id ? "page" : undefined}>
            <Icon name={icon} />
            <span>{t(`settings.${id}`)}{phone && <span className="links__note">{t(id === "downloads" && !account.is_manager ? "settings.downloads.note.own" : `settings.${id}.note`)}</span>}</span>
            {phone && <Icon name="chevronEnd" size={18} />}
          </Link>
        </li>
      ))}
    </ul>
  );
  if (phone && open === undefined) {
    return <section className="screen"><BackToMe /><h1 className="screen__title">{t("settings.title")}</h1><nav aria-label={t("settings.title")}>{list}</nav></section>;
  }
  return (
    <section className="screen settings">
      {phone ? <Link className="screen__back" to="/settings"><Icon name="back" size={20} />{t("settings.title")}</Link>
        : <nav className="settings__nav" aria-label={t("settings.title")}><BackToMe />{list}</nav>}
      <div className="settings__page">
        <h1 className="screen__title">{t(`settings.${open!.id}`)}</h1>
        {open!.panels!(account.is_manager)}
      </div>
    </section>
  );
}

/** An address may name a panel further down the page (`#storage`). */
function useJumpTo(group: string | undefined) {
  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (target) document.getElementById(target)?.scrollIntoView?.({ block: "start" });
  }, [group]);
}
