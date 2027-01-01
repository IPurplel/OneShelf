import { lazy, type ReactElement } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";

import { HomeScreen } from "@/features/home/HomeScreen";
import { SearchScreen } from "@/features/search/SearchScreen";
import { ShelfScreen } from "@/features/shelf/ShelfScreen";
import { WorkScreen } from "@/features/work/WorkScreen";
import { readerRoute } from "@/features/reader/preload";

// The everyday screens load with the app; the rest arrive when first opened, so the first page a phone
// downloads is not every screen at once (the single bundle was 780 kB).
const PartsPage = import.meta.env.DEV ? lazy(() => import("@/dev/PartsPage").then(m => ({ default: m.PartsPage }))) : null;
const DiscoverScreen = lazy(() => import("@/features/discover/DiscoverScreen").then(m => ({ default: m.DiscoverScreen })));
const DownloadsScreen = lazy(() => import("@/features/downloads/DownloadsScreen").then(m => ({ default: m.DownloadsScreen })));
const FirstRunScreen = lazy(() => import("@/features/firstrun/FirstRunScreen").then(m => ({ default: m.FirstRunScreen })));
const FollowingScreen = lazy(() => import("@/features/following/FollowingScreen").then(m => ({ default: m.FollowingScreen })));
const SettingsScreen = lazy(() => import("@/features/settings/SettingsScreen").then(m => ({ default: m.SettingsScreen })));
const SourcesScreen = lazy(() => import("@/features/sources/SourcesScreen").then(m => ({ default: m.SourcesScreen })));
const AddSourcesScreen = lazy(() => import("@/features/sources/AddSourcesScreen").then(m => ({ default: m.AddSourcesScreen })));
const ReadRoute = lazy(readerRoute);
const MeScreen = lazy(() => import("@/features/me/MeScreen").then(m => ({ default: m.MeScreen })));
const StatsScreen = lazy(() => import("@/features/stats/StatsScreen").then(m => ({ default: m.StatsScreen })));
const CollectionScreen = lazy(() => import("@/features/shelf/CollectionScreen").then(m => ({ default: m.CollectionScreen })));
const QuotesScreen = lazy(() => import("@/features/quotes/QuotesScreen").then(m => ({ default: m.QuotesScreen })));
const HistoryScreen = lazy(() => import("@/features/history/HistoryScreen").then(m => ({ default: m.HistoryScreen })));

/** One place to find something to read: the search field, and while it is empty what the sources have. */
const Explore = () => <SearchScreen><DiscoverScreen /></SearchScreen>;

/** An old address keeps working, with everything that was after its question mark. */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

/** New chapters are one view of the shelf. */
function ShelfRoute() {
  const [params] = useSearchParams();
  return params.get("view") === "new" ? <FollowingScreen /> : <ShelfScreen />;
}

export type AppRoute = { path: string; element: ReactElement };

export const routes: AppRoute[] = [
  { path: "/", element: <HomeScreen /> },
  { path: "/search", element: <Moved to="/discover" /> },
  { path: "/discover", element: <Explore /> },
  { path: "/shelf", element: <ShelfRoute /> },
  { path: "/shelves/:collectionId", element: <CollectionScreen /> },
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
