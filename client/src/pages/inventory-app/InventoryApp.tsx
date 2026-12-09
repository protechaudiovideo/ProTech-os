// Inventory module (the Replit "ProTech Inventory" app) inside ProTech OS: the app's own App.tsx, with its
// providers and animated pages, under the /inventory base path and inside the ProTech OS shell. ProTech OS
// sign-in and theme replace the app's login pages and theme switch (D-07).
import { Switch, Route, Redirect, Router as WouterRouter, useLocation } from "wouter";
import { queryClient } from "@/pages/inventory-app/lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/pages/inventory-app/components/ui/toaster";
import { TooltipProvider } from "@/pages/inventory-app/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/pages/inventory-app/lib/auth";
import { ThemeProvider } from "@/pages/inventory-app/lib/theme";
import { EditModeProvider } from "@/pages/inventory-app/lib/edit-mode";
import { EditModalProvider } from "@/pages/inventory-app/lib/edit-modal-context";
import { DragDropProvider } from "@/pages/inventory-app/lib/drag-drop";
import { SelectionProvider } from "@/pages/inventory-app/lib/selection-context";
import { AddActionProvider } from "@/pages/inventory-app/lib/add-action-context";
import { AddItemProvider } from "@/pages/inventory-app/lib/add-item-context";
import { NavigationDirectionProvider, useNavigationDirection } from "@/pages/inventory-app/lib/navigation-direction";
import { MainLayout } from "@/pages/inventory-app/components/layout/main-layout";
import { AnimatePresence, motion } from "framer-motion";
import NotFound from "@/pages/inventory-app/pages/not-found";
import "./inventory-app.css";
import { Loader2 } from "lucide-react";
import React, { lazy, Suspense, useMemo } from "react";

const HomePage = lazy(() => import("@/pages/inventory-app/pages/home"));
const LocationPage = lazy(() => import("@/pages/inventory-app/pages/location"));
const SearchPage = lazy(() => import("@/pages/inventory-app/pages/search"));
const LogsPage = lazy(() => import("@/pages/inventory-app/pages/logs"));
const SettingsPage = lazy(() => import("@/pages/inventory-app/pages/settings"));
const LowStockPage = lazy(() => import("@/pages/inventory-app/pages/low-stock"));
const LowStockLocationPage = lazy(() => import("@/pages/inventory-app/pages/low-stock-location"));
const SmsLogsPage = lazy(() => import("@/pages/inventory-app/pages/sms-logs"));

function LoadingScreen() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <Loader2 className="w-8 h-8 animate-spin text-primary" />
    </div>
  );
}

function ProtectedRoute({ component: Component, routeKey }: { component: () => React.JSX.Element; routeKey?: string }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (!user) {
    return <Redirect to="/login" />;
  }

  return <Component key={routeKey} />;
}

function AuthRoute({ component: Component }: { component: React.ComponentType }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (user) {
    return <Redirect to="/" />;
  }

  return <Component />;
}

function AnimatedPageWrapper({ children, pageKey }: { children: React.ReactNode; pageKey: string }) {
  const { direction } = useNavigationDirection();
  const slideDistance = 80;
  
  const variants = useMemo(() => ({
    initial: {
      x: direction === "back" ? -slideDistance : slideDistance,
      opacity: 0,
    },
    animate: {
      x: 0,
      opacity: 1,
    },
    exit: {
      x: direction === "back" ? slideDistance : -slideDistance,
      opacity: 0,
    },
  }), [direction]);

  return (
    <motion.div
      key={pageKey}
      variants={variants}
      initial="initial"
      animate="animate"
      exit="exit"
      transition={{ duration: 0.2, ease: [0.25, 0.1, 0.25, 1] }}
      className="flex-1 flex flex-col"
    >
      {children}
    </motion.div>
  );
}

function ProtectedContent({ children }: { children: React.ReactNode; pageKey?: string }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (!user) {
    // ProTech OS signs people in (D-07).
    window.location.assign("/login");
    return null;
  }

  return <>{children}</>;
}

function LazyFallback() {
  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
    </div>
  );
}

function ProtectedRoutes() {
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
      <AnimatePresence mode="wait" initial={false}>
        <AnimatedPageWrapper pageKey={pageKey} key={pageKey}>
          <Suspense fallback={<LazyFallback />}>
            <Switch>
              <Route path="/">
                <ProtectedContent pageKey="search">
                  <SearchPage />
                </ProtectedContent>
              </Route>
              <Route path="/inventory">
                <ProtectedContent pageKey="inventory">
                  <HomePage />
                </ProtectedContent>
              </Route>
              <Route path="/location/:locationId/:folderId">
                <ProtectedContent pageKey={pageKey}>
                  <LocationPage />
                </ProtectedContent>
              </Route>
              <Route path="/location/:locationId">
                <ProtectedContent pageKey={pageKey}>
                  <LocationPage />
                </ProtectedContent>
              </Route>
              <Route path="/search">
                <Redirect to="/" />
              </Route>
              <Route path="/logs">
                <ProtectedContent pageKey="logs">
                  <LogsPage />
                </ProtectedContent>
              </Route>
              <Route path="/low-stock">
                <ProtectedContent pageKey="low-stock">
                  <LowStockPage />
                </ProtectedContent>
              </Route>
              <Route path="/low-stock/:locationSlug">
                <ProtectedContent pageKey={pageKey}>
                  <LowStockLocationPage />
                </ProtectedContent>
              </Route>
              <Route path="/settings">
                <ProtectedContent pageKey="settings">
                  <SettingsPage />
                </ProtectedContent>
              </Route>
              <Route path="/sms-logs">
                <ProtectedContent pageKey="sms-logs">
                  <SmsLogsPage />
                </ProtectedContent>
              </Route>
              <Route>
                <NotFound />
              </Route>
            </Switch>
          </Suspense>
        </AnimatedPageWrapper>
      </AnimatePresence>
    </MainLayout>
  );
}

function Router() {
  // ProTech OS: the app's login, sign-up and password pages are ProTech OS's (D-07).
  return (
    <Suspense fallback={<LoadingScreen />}>
      <ProtectedRoutes />
    </Suspense>
  );
}

/** Under /inventory in ProTech OS; the app's own paths (/, /inventory, /location/...) sit below it. */
export const INVENTORY_BASE = "/inventory";

export default function InventoryApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <AuthProvider>
            <NavigationDirectionProvider>
              <EditModeProvider>
                <EditModalProvider>
                  <DragDropProvider>
                    <SelectionProvider>
                      <AddActionProvider>
                        <AddItemProvider>
                          <Toaster />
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
              </EditModeProvider>
            </NavigationDirectionProvider>
          </AuthProvider>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

