import { AppOpening, loadApp } from '@/shell/AppOpening';
// Inventory module (the Replit "ProTech Inventory" app) inside ProTech OS: the app's own App.tsx, with its
// providers and animated pages, under the /inventory base path and inside the ProTech OS shell. ProTech OS
// sign-in and theme replace the app's login pages and theme switch (D-07).
import { LoadError } from '@/components/load-error';
import { Switch, Route, Redirect, Router as WouterRouter, useLocation } from "wouter";
import { queryClient } from "@/pages/inventory-app/lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/pages/inventory-app/lib/auth";
import { EditModalProvider } from "@/pages/inventory-app/lib/edit-modal-context";
import { DragDropProvider } from "@/pages/inventory-app/lib/drag-drop";
import { SelectionProvider } from "@/pages/inventory-app/lib/selection-context";
import { AddActionProvider } from "@/pages/inventory-app/lib/add-action-context";
import { AddItemProvider } from "@/pages/inventory-app/lib/add-item-context";
import { NavigationDirectionProvider, useNavigationDirection } from "@/pages/inventory-app/lib/navigation-direction";
import { ReservationsPage } from "./components/reservations";
import { MainLayout } from "@/pages/inventory-app/components/layout/main-layout";
import NotFound from "@/pages/inventory-app/pages/not-found";
import "./inventory-app.css";
import React, { Suspense } from "react";
import { lazySection, usePreloadSections } from "@/lib/lazy-section";

const HomePage = lazySection(() => import("@/pages/inventory-app/pages/home"));
const LocationPage = lazySection(() => import("@/pages/inventory-app/pages/location"));
const SearchPage = loadApp(() => import("@/pages/inventory-app/pages/search"));
const LogsPage = lazySection(() => import("@/pages/inventory-app/pages/logs"));
const StagingPage = lazySection(() => import("@/pages/inventory-app/pages/staging"));
const SettingsPage = lazySection(() => import("@/pages/inventory-app/pages/settings"));
const LowStockPage = lazySection(() => import("@/pages/inventory-app/pages/low-stock"));
const LowStockLocationPage = lazySection(() => import("@/pages/inventory-app/pages/low-stock-location"));
/** Fetched in the background once the app is open, so moving between its sections never waits (lib/lazy-section.ts). */
const SECTIONS = [HomePage, LocationPage, SearchPage, LogsPage, SettingsPage, LowStockPage, LowStockLocationPage];

function AnimatedPageWrapper({ children }: { children: React.ReactNode }) {
  const { direction } = useNavigationDirection();
  // Fade only within Inventory. Translating this wrapper would move Back
  // targets and make fixed children relative to the transitioning page.
  return (
    <div className={`flex-1 flex flex-col${direction === "none" ? "" : " pt-results-enter"}`}>
      {children}
    </div>
  );
}

function ProtectedRoutes() {
  usePreloadSections(SECTIONS);
  const [location] = useLocation();

  const getPageKey = () => {
    if (location === "/" || location === "/search") return "search";
    if (location === "/inventory") return "inventory";
    if (location.startsWith("/location/")) {
      const parts = location.split("/");
      if (parts.length >= 4) return `folder-${parts[3]}`;
      return `location-${parts[2]}`;
    }
    if (location.startsWith("/low-stock/")) return `low-stock-${location.split("/")[2]}`;
    if (location === "/low-stock") return "low-stock";
    if (location === "/logs") return "logs";
    if (location === "/settings") return "settings";
    return location;
  };

  const pageKey = getPageKey();

  return (
    <MainLayout>
      {/* A retained exit would render the live Switch at the new URL twice. */}
      <AnimatedPageWrapper key={pageKey}>
        <Suspense fallback={<AppOpening />}>
          <Switch>
            <Route path="/">
              <SearchPage />
            </Route>
            <Route path="/reservations" component={ReservationsPage} />
            <Route path="/staging" component={StagingPage} />
            <Route path="/inventory">
              <HomePage />
            </Route>
            <Route path="/location/:locationId/:folderId">
              <LocationPage />
            </Route>
            <Route path="/location/:locationId">
              <LocationPage />
            </Route>
            <Route path="/search">
              <Redirect to="/" />
            </Route>
            <Route path="/logs">
              <LogsPage />
            </Route>
            <Route path="/low-stock">
              <LowStockPage />
            </Route>
            <Route path="/low-stock/:locationSlug">
              <LowStockLocationPage />
            </Route>
            <Route path="/settings">
              <SettingsPage />
            </Route>
            <Route>
              <NotFound />
            </Route>
          </Switch>
        </Suspense>
      </AnimatedPageWrapper>
    </MainLayout>
  );
}

function Router() {
  // The shell owns sign-in. A failed Inventory profile lookup must not navigate away.
  const { user, isLoading, profileError, refreshUser } = useAuth();
  const [location] = useLocation();
  React.useEffect(() => {
    if (location === "/" || location === "/search") void SearchPage.preload().catch(() => {});
  }, [location]);
  if (isLoading) return <AppOpening />;
  if (!user) return <LoadError label="your Inventory profile" error={profileError} retry={() => void refreshUser()} />;
  return (
    <Suspense fallback={<AppOpening />}>
      <ProtectedRoutes />
    </Suspense>
  );
}

/** Under /inventory in ProTech OS; the app's own paths (/, /inventory, /location/...) sit below it. */
export const INVENTORY_BASE = "/inventory";

export default function InventoryApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
          <AuthProvider>
            <NavigationDirectionProvider>
              <EditModalProvider>
                <DragDropProvider>
                  <SelectionProvider>
                    <AddActionProvider>
                      <AddItemProvider>
                        <WouterRouter base={INVENTORY_BASE}>
                          <div className="inventory-app -m-4 sm:-m-6" data-testid="page-inventory">
                            <Router />
                          </div>
                        </WouterRouter>
                      </AddItemProvider>
                    </AddActionProvider>
                  </SelectionProvider>
                </DragDropProvider>
              </EditModalProvider>
            </NavigationDirectionProvider>
          </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

