import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { LazyMotion, MotionConfig } from "motion/react";
import * as m from "motion/react-m";

import { useI18n } from "@/i18n/i18n";
import { TRANSITION_EASE } from "@/lib/motion";
import { MOBILE_QUERY, useMediaQuery } from "./useMediaQuery";
import { BottomNav } from "./BottomNav";
import { Header } from "./Header";
import { Sidebar } from "./Sidebar";
import { NotificationsDrawer } from "@/features/notifications/NotificationsDrawer";
import { Drawer } from "@/components/Drawer";
import { Icon } from "@/components/Icon";
import { LoadingState } from "@/components/LoadingState";
import { DESTINATIONS, destinationForPath } from "./navigation";
import { routes } from "./routes";

/** The chapters of the reader are one screen: going on to the next one neither fades it out nor builds it again. */
const screenOf = (pathname: string) => (pathname.startsWith("/read/") ? "/read" : pathname);

function Layout() {
  const { t } = useI18n();
  const [panel, setPanel] = useState<null | "notifications" | "attention" | "more">(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const location = useLocation();
  const currentDestination = destinationForPath(location.pathname);
  useEffect(closePanel, [location, closePanel]);
  const mobile = useMediaQuery(MOBILE_QUERY);
  const mainRef = useRef<HTMLElement>(null);
  // A new screen starts at its top, with focus on it, as a page load would (WCAG 2.4.3). The first screen
  // is a real page load: focus stays at the document start, so the skip link is still the first stop.
  const firstScreen = useRef(true);
  const screen = screenOf(location.pathname);
  useEffect(() => {
    if (firstScreen.current) {
      firstScreen.current = false;
      return;
    }
    window.scrollTo({ top: 0 });
    mainRef.current?.focus({ preventScroll: true });
  }, [screen]);

  return (
    <div className="layout">
      <a className="skip-link" href="#main">{t("skip.content")}</a>
      {!mobile && (
        <aside className="layout__sidebar">
          <Sidebar />
        </aside>
      )}
      <div className="layout__body">
        <Header onOpenNotifications={() => setPanel("notifications")} onOpenAttention={() => setPanel("attention")} />
        <main id="main" ref={mainRef} className="layout__main" tabIndex={-1}>
          <m.div
            key={screen}
            // A page to read is not faded in: it is what was asked for, and it is often here already.
            initial={screen === "/read" ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={TRANSITION_EASE}
          >
            <Suspense fallback={<LoadingState />}>
              <Outlet />
            </Suspense>
          </m.div>
        </main>
      </div>
      {mobile && <BottomNav moreOpen={panel === "more"} onOpenMore={() => setPanel("more")} />}
      {panel === "more" && (
        <Drawer title={t("nav.more")} onClose={closePanel}>
          <nav className="more__nav" aria-label={t("nav.more")}>
            {DESTINATIONS.filter(destination => !destination.mobile).map(destination =>
              currentDestination?.path === destination.path ? (
                <span key={destination.path} className="more__current" aria-current="page">
                  <Icon name={destination.icon} />
                  <span>{t(destination.labelKey)}</span>
                  <span className="more__currentHint">{t("nav.current")}</span>
                </span>
              ) : (
                <Link key={destination.path} className="button" to={destination.path} onClick={closePanel}>
                  <Icon name={destination.icon} />{t(destination.labelKey)}
                </Link>
              ))}
            <button type="button" className="button" onClick={() => setPanel("notifications")}>
              <Icon name="bell" />{t("notify.title")}
            </button>
          </nav>
        </Drawer>
      )}
      {(panel === "notifications" || panel === "attention") && (
        <NotificationsDrawer attentionOnly={panel === "attention"} onClose={closePanel} />
      )}
    </div>
  );
}

const loadMotionFeatures = () => import("@/lib/motionFeatures").then((module) => module.default);

export function App() {
  return (
    // One switch for every animation: a reader who asked for less motion gets none of the decorative kind.
    // The engine arrives after the first paint; `strict` refuses a full `motion` component that would bring it
    // back into the first download.
    <MotionConfig reducedMotion="user">
    <LazyMotion features={loadMotionFeatures} strict>
    <Routes>
      <Route element={<Layout />}>
        {routes.map((route) => (
          <Route key={route.path} path={route.path} element={route.element} />
        ))}
      </Route>
    </Routes>
    </LazyMotion>
    </MotionConfig>
  );
}
