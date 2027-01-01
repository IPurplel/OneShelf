import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";

import { useAccounts } from "@/app/accounts";
import { BEHIND_YOUR_BOOK, type Place } from "@/app/places";
import { useActiveDownloads } from "@/app/useActiveDownloads";
import { AccountBook } from "@/components/AccountBook";
import { Button } from "@/components/Button";
import { Icon, type IconName } from "@/components/Icon";
import { Ledge } from "@/components/Ledge";
import { Notice } from "@/components/Notice";
import { useI18n } from "@/i18n/i18n";
import { MyReading } from "./MyReading";
import "./me.css";

// What is only opened now and then comes when it is opened.
const People = lazy(() => import("@/features/profiles/People").then((m) => ({ default: m.People })));
const LookDialog = lazy(() => import("@/features/profiles/LookDialog").then((m) => ({ default: m.LookDialog })));
const PasswordDialog = lazy(() => import("@/features/profiles/PasswordDialog").then((m) => ({ default: m.PasswordDialog })));
const Devices = lazy(() => import("@/features/profiles/Devices").then((m) => ({ default: m.Devices })));
const DeleteAccount = lazy(() => import("@/features/profiles/DeleteAccount").then((m) => ({ default: m.DeleteAccount })));
const NameFirst = lazy(() => import("@/features/profiles/FirstStart").then((m) => ({ default: m.NameFirst })));

type Open = "look" | "password" | "devices" | "delete" | "name" | null;

/** What is yours: who you are here, how your reading goes, and the way to every page behind your book. */
export function MeScreen() {
  const { t, tn, language, toggleLanguage } = useI18n();
  const { account, accounts, supported, setupRequired, refresh, switchAccount } = useAccounts();
  const { pending, failed } = useActiveDownloads();
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const named = supported && !setupRequired;
  const others = accounts.length > 1;
  // The last account manager cannot go: nobody could look after the others.
  const mayLeave = !account.is_manager || accounts.some((each) => each.is_manager && each.id !== account.id);

  const action = (icon: IconName, label: string, onClick: () => void) => (
    <li><button type="button" className="links__link" onClick={onClick}><Icon name={icon} /><span>{label}</span></button></li>
  );
  const place = (path: string) => {
    const { label, icon } = BEHIND_YOUR_BOOK.find((each) => each.path === path) as Place;
    const note = path !== "/downloads" ? null : pending > 0 ? tn("nav.downloadsActive", pending) : failed > 0 ? tn("nav.downloadsFailed", failed) : null;
    return (
      <li key={path}>
        <Link className="links__link" to={path}>
          <Icon name={icon} /><span>{t(label)}{note && <span className="links__note">{note}</span>}</span>
          <Icon name="chevronEnd" size={18} />
        </Link>
      </li>
    );
  };

  return (
    <div className={supported ? "me" : "me me--plain"}>
      {supported && (
        <section className="me__who" aria-labelledby="me-name">
          {account.name !== "" && <div className="me__book"><AccountBook icon={account.icon} color={account.color} size="standing" /><Ledge /></div>}
          <div className="me__words">
            <h1 id="me-name" className="screen__title"><bdi>{account.name || t("me.title")}</bdi></h1>
            {account.is_manager && others && <p className="me__role">{t("me.manager")}</p>}
          </div>
          {named && (
            <ul className="links me__actions">
              {action("edit", t("account.look.title"), () => setOpen("look"))}
              {action("lock", t(account.is_protected ? "account.pass.change" : "account.pass.set"), () => setOpen("password"))}
              {account.is_protected && action("devices", t("account.devices.title"), () => setOpen("devices"))}
              {(others || account.is_protected) && action("leave", t(others ? "account.switch" : "account.signOut"), () => void switchAccount())}
              {mayLeave && action("trash", t("account.delete"), () => setOpen("delete"))}
            </ul>
          )}
        </section>
      )}
      <div className="me__rest">
        {!supported && <h1 className="screen__title">{t("me.title")}</h1>}
        {supported && setupRequired && account.is_manager && (
          <Notice action={<Button variant="primary" onClick={() => setOpen("name")}>{t("account.first.open")}</Button>}>{t("me.nameIt")}</Notice>
        )}
        <section className="paper me__reading" aria-labelledby="me-reading">
          <h2 id="me-reading">{t("me.reading")}</h2>
          <MyReading />
          <ul className="links" aria-label={t("me.reading")}>{["/stats", "/history", "/quotes"].map(place)}</ul>
        </section>
        <ul className="links" aria-label={t("me.household")}>
          {["/downloads", "/settings", ...(account.is_manager ? ["/sources"] : [])].map(place)}
          <li>
            <button type="button" className="links__link" onClick={toggleLanguage}>
              <Icon name="language" /><span lang={language === "en" ? "ar" : "en"}>{t("header.language")}</span>
            </button>
          </li>
        </ul>
        {supported && account.is_manager && <Suspense fallback={null}><People /></Suspense>}
      </div>
      <Suspense fallback={null}>
        {open === "look" && <LookDialog onClose={close} />}
        {open === "password" && <PasswordDialog account={account} onClose={close} />}
        {open === "devices" && <Devices onClose={close} />}
        {open === "delete" && <DeleteAccount account={account} onClose={close} />}
        {open === "name" && <NameFirst account={account} alone={!others} onNamed={async () => { await refresh(); close(); }} onClose={close} />}
      </Suspense>
    </div>
  );
}
