import { type ComponentType, lazy, type ReactElement } from "react";
import { Navigate, useLocation } from "react-router-dom";

import { HomeScreen } from "@/features/home/HomeScreen";
import { ShelfScreen } from "@/features/shelf/ShelfScreen";
import { WorkScreen } from "@/features/work/WorkScreen";
import { readerRoute } from "@/features/reader/preload";

// The everyday screens load with the app; the rest arrive when first opened, so the first page a phone
// downloads is not every screen at once (the single bundle was 780 kB).
const PartsPage = import.meta.env.DEV ? lazy(() => import("@/dev/PartsPage").then(m => ({ default: m.PartsPage }))) : null;
/** The code of the page that was opened by its address is fetched at once, while OneShelf is still asked who is reading. */
function screen(address: RegExp, load: () => Promise<{ default: ComponentType }>) {
  if (address.test(window.location.pathname)) void load().catch(() => { /* asked for again when it is drawn */ });
  return lazy(load);
}
/** One place to find something to read: the search field, and while it is empty what the sources have. */
const Explore = screen(/^\/discover/, async () => {
  const [{ SearchScreen }, { DiscoverScreen }] = await Promise.all([import("@/features/search/SearchScreen"), import("@/features/discover/DiscoverScreen")]);
  return { default: () => <SearchScreen><DiscoverScreen /></SearchScreen> };
});
const DownloadsScreen = screen(/^\/downloads/, () => import("@/features/downloads/DownloadsScreen").then(m => ({ default: m.DownloadsScreen })));
const FirstRunScreen = screen(/^\/first-run/, () => import("@/features/firstrun/FirstRunScreen").then(m => ({ default: m.FirstRunScreen })));
const SettingsScreen = screen(/^\/settings/, () => import("@/features/settings/SettingsScreen").then(m => ({ default: m.SettingsScreen })));
const SourcesScreen = screen(/^\/sources\/?$/, () => import("@/features/sources/SourcesScreen").then(m => ({ default: m.SourcesScreen })));
const AddSourcesScreen = screen(/^\/sources\/add/, () => import("@/features/sources/AddSourcesScreen").then(m => ({ default: m.AddSourcesScreen })));
const ReadRoute = screen(/^\/read\//, readerRoute);
const MeScreen = screen(/^\/me/, () => import("@/features/me/MeScreen").then(m => ({ default: m.MeScreen })));
const StatsScreen = screen(/^\/stats/, () => import("@/features/stats/StatsScreen").then(m => ({ default: m.StatsScreen })));
const CollectionScreen = screen(/^\/shelves\//, () => import("@/features/shelf/CollectionScreen").then(m => ({ default: m.CollectionScreen })));
const QuotesScreen = screen(/^\/quotes/, () => import("@/features/quotes/QuotesScreen").then(m => ({ default: m.QuotesScreen })));
const HistoryScreen = screen(/^\/history/, () => import("@/features/history/HistoryScreen").then(m => ({ default: m.HistoryScreen })));

/** An old address keeps working, with everything that was after its question mark. */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export type AppRoute = { path: string; element: ReactElement };

export const routes: AppRoute[] = [
  { path: "/", element: <HomeScreen /> },
  { path: "/search", element: <Moved to="/discover" /> },
  { path: "/discover", element: <Explore /> },
  { path: "/shelf", element: <ShelfScreen /> },
  { path: "/shelves/:collectionId", element: <CollectionScreen /> },
  // New chapters are one view of the shelf.
  { path: "/following", element: <Navigate to="/shelf?view=new" replace /> },
  { path: "/me", element: <MeScreen /> },
  { path: "/downloads", element: <DownloadsScreen /> },
  { path: "/sources", element: <SourcesScreen /> },
  { path: "/sources/add/:way?", element: <AddSourcesScreen /> },
  { path: "/settings", element: <SettingsScreen /> },
  { path: "/settings/:section", element: <SettingsScreen /> },
  { path: "/first-run", element: <FirstRunScreen /> },
  { path: "/quotes", element: <QuotesScreen /> },
  { path: "/history", element: <HistoryScreen /> },
  { path: "/stats", element: <StatsScreen /> },
  { path: "/works/:workId", element: <WorkScreen /> },
  { path: "/read/:unitId", element: <ReadRoute /> },
  // Somebody kept the address of "Who is reading?", and is somebody already.
  { path: "/who", element: <Navigate to="/" replace /> },
  ...(PartsPage ? [{ path: "/dev/parts", element: <PartsPage /> }] : []),
];
