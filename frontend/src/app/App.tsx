import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Outlet, Route, Routes, useLocation } from "react-router-dom";

import { useReachable } from "@/api/connection";
import { LinkButton } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Skeleton } from "@/components/Skeleton";
import { useI18n } from "@/i18n/i18n";
import { BottomTabs } from "./BottomTabs";
import { usePageTitle, usePlaceTitle } from "./pageTitle";
import { titleOf } from "./places";
import { routes } from "./routes";
import { personal } from "@/lib/storage";
import { useScrollMemory } from "./scrollMemory";
import { TopBar } from "./TopBar";
import { MOBILE_QUERY, useMediaQuery } from "./useMediaQuery";

/** Asked for when the bell is pressed: the first page does not carry it. */
const NotificationsDrawer = lazy(() => import("@/features/notifications/NotificationsDrawer").then((m) => ({ default: m.NotificationsDrawer })));

/** The chapters of the reader are one screen: going on to the next one does not build it again. */
const screenOf = (pathname: string) => (pathname.startsWith("/read/") ? "/read" : pathname);

/** `/` goes to the search field of the page, as on most of the web; never while something is being written. */
function useSlash() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || at.isContentEditable
        || at.matches("input, textarea, select") || document.querySelector("dialog[open]") !== null) return;
      const field = document.querySelector<HTMLInputElement>("input[data-search]");
      if (field === null) return;
      event.preventDefault();
      field.focus();
      field.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Places read while OneShelf could not be reached go to it when it answers. Nearly always there are none. */
function useUnsavedPlaces(reachable: boolean) {
  useEffect(() => {
    if (!reachable || personal.names("unsaved.").length === 0) return;
    void import("@/features/reader/unsaved").then((m) => m.sendUnsaved()).catch(() => {});
  }, [reachable]);
}

function Layout() {
  const { t } = useI18n();
  const location = useLocation();
  const screen = screenOf(location.pathname);
  const reading = screen === "/read";
  const phone = useMediaQuery(MOBILE_QUERY);
  const reachable = useReachable();
  useUnsavedPlaces(reachable);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const closeNotices = useCallback(() => setNoticesOpen(false), []);
  useEffect(closeNotices, [location, closeNotices]);
  const title = titleOf(location.pathname);
  usePlaceTitle(title && t(title));
  useSlash();
  useScrollMemory(screen);

  // Focus goes to a new screen, as a page load would (WCAG 2.4.3). The first screen is a real page load: focus
  // stays at the document start, so the skip link is still the first stop.
  const main = useRef<HTMLElement>(null);
  const firstScreen = useRef(true);
  useEffect(() => {
    if (firstScreen.current) firstScreen.current = false;
    else main.current?.focus({ preventScroll: true });
  }, [screen]);

  return (
    <div className="layout">
      <a className="button button--primary skip-link" href="#main">{t("skip.content")}</a>
      {/* A book takes the whole screen. */}
      {!reading && <TopBar phone={phone} onOpenNotices={() => setNoticesOpen(true)} />}
      <div role="status">{!reachable && <p className="offline">{t("offline.line")}</p>}</div>
      <main id="main" ref={main} className="layout__main" tabIndex={-1}>
        <ErrorBoundary key={screen}>
          <Suspense fallback={<Skeleton />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
      {phone && !reading && <BottomTabs />}
      {noticesOpen && <ErrorBoundary><Suspense fallback={null}><NotificationsDrawer onClose={closeNotices} /></Suspense></ErrorBoundary>}
    </div>
  );
}

/** A mistyped or very old address. */
function NoSuchPage() {
  const { t } = useI18n();
  usePageTitle(t("page.none.title"));
  return <Empty level={1} title={t("page.none.title")} action={<LinkButton variant="primary" to="/">{t("page.none.home")}</LinkButton>}>{t("page.none.why")}</Empty>;
}

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        {routes.map((route) => <Route key={route.path} path={route.path} element={route.element} />)}
        <Route path="*" element={<NoSuchPage />} />
      </Route>
    </Routes>
  );
}
