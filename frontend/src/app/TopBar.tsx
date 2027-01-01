import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { AccountBook } from "@/components/AccountBook";
import { Brand } from "@/components/Brand";
import { IconButton } from "@/components/Button";
import { SearchField } from "@/components/Field";
import { Menu, type MenuEntry } from "@/components/Menu";
import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";
import { useAccounts } from "./accounts";
import { useNotifications } from "./notifications";
import { BEHIND_YOUR_BOOK, PLACES, placeOf } from "./places";
import { useActiveDownloads } from "./useActiveDownloads";

/** The one bar of a desk. On a phone it holds what the four tabs at the bottom do not. */
export function TopBar({ phone, onOpenNotices }: { phone: boolean; onOpenNotices: () => void }) {
  const { t, tn } = useI18n();
  const { unseen, attention } = useNotifications();
  const here = placeOf(useLocation().pathname);
  // Explore has its own search field: two of them on one page would only ask which one to use.
  const exploring = here?.path === "/discover";
  return (
    <header className="topbar">
      <div className="topbar__row">
        <Link className="brand" to="/"><Brand /></Link>
        {phone ? <span className="topbar__gap" /> : <>
          <nav className="topbar__nav" aria-label={t("nav.primary")}>
            {PLACES.map((place) => (
              <Link key={place.path} className="topbar__place" to={place.path} aria-current={here === place ? "page" : undefined}>{t(place.label)}</Link>
            ))}
          </nav>
          {exploring ? <span className="topbar__gap" /> : <Search />}
        </>}
        <div className="topbar__end">
          {phone && !exploring && <Link className="iconbutton" to="/discover" aria-label={t("nav.search")} title={t("nav.search")}><Icon name="search" /></Link>}
          {!phone && <Downloads />}
          <IconButton icon="bell" count={unseen} onClick={onOpenNotices} aria-haspopup="dialog"
                      label={attention > 0 ? tn("notify.openAttention", attention) : unseen > 0 ? tn("notify.openUnseen", unseen) : t("notify.title")} />
          {!phone && <AccountButton />}
        </div>
      </div>
    </header>
  );
}

function Search() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  return (
    <form className="topbar__search" role="search" onSubmit={(event) => {
      event.preventDefault();
      if (query.trim() === "") return;
      navigate(`/discover?${new URLSearchParams({ q: query.trim() })}`);
    }}>
      <SearchField label={t("nav.searchField")} value={query} onChange={setQuery} answersSlash />
    </form>
  );
}

/** Downloads come into the bar only while they have something to say. */
function Downloads() {
  const { tn } = useI18n();
  const { pending, failed } = useActiveDownloads();
  if (pending === 0 && failed === 0) return null;
  const label = pending > 0 ? tn("nav.downloadsActive", pending) : tn("nav.downloadsFailed", failed);
  return (
    <Link className="iconbutton" to="/downloads" aria-label={label} title={label}>
      <Icon name="downloads" />
      <span className="iconbutton__count" aria-hidden="true">{Math.min(99, pending || failed)}</span>
    </Link>
  );
}

function AccountButton() {
  const { t, language, toggleLanguage } = useI18n();
  const { account, accounts, switchAccount } = useAccounts();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const here = placeOf(useLocation().pathname);
  const name = account.name || t("nav.me");
  const entries: MenuEntry[] = [
    { label: t("nav.me"), icon: "people", to: "/me" },
    "rule",
    ...BEHIND_YOUR_BOOK.filter(({ path }) => path !== "/sources" || account.is_manager)
      .map(({ path, label, icon }) => ({ label: t(label), icon, to: path })),
    "rule",
    // Written in the language it leads to, for the person who cannot read this one.
    { label: t("header.language"), lang: language === "en" ? "ar" : "en", icon: "language", onSelect: toggleLanguage },
    ...(accounts.length > 1 || account.is_protected
      ? [{ label: t("account.switch"), icon: "leave", onSelect: () => void switchAccount() } as const] : []),
  ];
  return <>
    <button type="button" className="topbar__account" aria-haspopup="menu" aria-expanded={anchor !== null} title={name}
            aria-label={t("account.menu", { name })} aria-current={here?.path === "/me" ? "true" : undefined}
            onClick={(event) => setAnchor(anchor === null ? event.currentTarget : null)}>
      <AccountBook icon={account.icon} color={account.color} />
    </button>
    {anchor && <Menu title={name} entries={entries} anchor={anchor} onClose={() => setAnchor(null)} />}
  </>;
}
