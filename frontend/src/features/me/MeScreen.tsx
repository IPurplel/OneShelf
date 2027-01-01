import { Link } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { BEHIND_YOUR_BOOK, type Place } from "@/app/places";
import { useActiveDownloads } from "@/app/useActiveDownloads";
import { AccountBook } from "@/components/AccountBook";
import { Icon } from "@/components/Icon";
import { useI18n } from "@/i18n/i18n";

/** What is yours: who you are here, and the way to every page behind your book. */
export function MeScreen() {
  const { t, tn, language, toggleLanguage } = useI18n();
  const { account, accounts, switchAccount } = useAccounts();
  const { pending } = useActiveDownloads();
  const at = (from: number, to: number) => BEHIND_YOUR_BOOK.slice(from, to).filter(({ path }) => path !== "/sources" || account.is_manager);
  const line = ({ path, label, icon }: Place) => (
    <li key={path}>
      <Link className="links__link" to={path}>
        <Icon name={icon} /><span>{t(label)}</span>
        {path === "/downloads" && pending > 0 && <span className="links__note">{tn("nav.downloadsActive", pending)}</span>}
        <Icon name="chevronEnd" size={18} />
      </Link>
    </li>
  );
  return (
    <section className="screen screen--narrow">
      <div className="me__who">
        {account.name !== "" && <AccountBook icon={account.icon} color={account.color} />}
        <h1 className="screen__title"><bdi>{account.name || t("nav.me")}</bdi></h1>
      </div>
      <ul className="links" aria-label={t("me.reading")}>{at(0, 3).map(line)}</ul>
      <ul className="links" aria-label={t("me.library")}>{at(3, 6).map(line)}</ul>
      <ul className="links" aria-label={t("nav.me")}>
        <li>
          <button type="button" className="links__link" onClick={toggleLanguage}>
            <Icon name="language" /><span lang={language === "en" ? "ar" : "en"}>{t("header.language")}</span>
          </button>
        </li>
        {(accounts.length > 1 || account.is_protected) && (
          <li><button type="button" className="links__link" onClick={() => void switchAccount()}><Icon name="leave" /><span>{t("account.switch")}</span></button></li>
        )}
      </ul>
    </section>
  );
}
