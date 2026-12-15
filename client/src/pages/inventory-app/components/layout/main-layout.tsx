import { ReactNode, useState, useEffect, useRef } from "react";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useEditModal, useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useInventoryExport } from "@/pages/inventory-app/hooks/use-inventory-export";
import { ModuleTabs } from "@/components/page-chrome";
import type { Location, Item } from "@shared/schema/inventory";
import {
  Download,
  Package,
  Search,
  FileText,
  Settings,
  ListChecks,
  ChevronRight,
  Menu,
  TrendingDown,
  Plus,
  FolderInput,
  Trash2,
} from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";
import { getFolderIcon } from "@/pages/inventory-app/components/inventory/add-folder-modal";
import { AddLocationModal } from "@/pages/inventory-app/components/inventory/add-location-modal";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { DeleteItemsDialog } from "@/pages/inventory-app/components/inventory/delete-items-dialog";
import { AddItemModal } from "@/pages/inventory-app/components/inventory/add-item-modal";

interface MainLayoutProps {
  children: ReactNode;
}

const sidebarNavItems = [
  { href: "/inventory", icon: Package, label: "Inventory" },
  { href: "/", icon: Search, label: "Search" },
  { href: "/low-stock", icon: TrendingDown, label: "Low Stock" },
  { href: "/logs", icon: FileText, label: "Logs" },
  { href: "/settings", icon: Settings, label: "Settings" },
];

export function MainLayout({ children }: MainLayoutProps) {
  const { user } = useAuth();
  const exportCSV = useInventoryExport();
  const { selectMode, setSelectMode, selectedIds, clearSelection, selectedCount } = useSelection();
  const { handler: addActionHandler } = useAddAction();
  const { isAddItemOpen, closeAddItem } = useAddItem();
  const { isEditModalOpen } = useEditModal();
  const setEditModalOpen = useEditModalReporter();
  const [location, navigate] = useLocation();
  const scrollArea = useRef<HTMLElement>(null);
  useEffect(() => {
    scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [location]);
  const [addLocationOpen, setAddLocationOpen] = useState(false);
  const [moveItemsOpen, setMoveItemsOpen] = useState(false);
  const [deleteItemsOpen, setDeleteItemsOpen] = useState(false);
  const [capturedMoveIds, setCapturedMoveIds] = useState<string[]>([]);
  const [capturedDeleteIds, setCapturedDeleteIds] = useState<string[]>([]);
  const [mobileSearchQuery, setMobileSearchQuery] = useState(
    () => sessionStorage.getItem("search:query") || ""
  );
  const [mobileKeyboardInset, setMobileKeyboardInset] = useState(0);
  
  // Keep a ref to always have the latest selectedIds (avoids stale closure issues)
  const selectedIdsRef = useRef<Set<string>>(selectedIds);
  selectedIdsRef.current = selectedIds;

  const { data: locations } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const handleMobileSearchChange = (value: string) => {
    setMobileSearchQuery(value);
    sessionStorage.setItem("search:query", value);

    if (location !== "/") {
      navigate("/");
      return;
    }

    window.dispatchEvent(
      new CustomEvent("inventory-search-query", { detail: value })
    );
  };

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const updateKeyboardInset = () => {
      const inset = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop
      );

      // Small viewport differences come from browser chrome, not the keyboard.
      setMobileKeyboardInset(inset > 120 ? inset : 0);
    };

    updateKeyboardInset();
    viewport.addEventListener("resize", updateKeyboardInset);
    viewport.addEventListener("scroll", updateKeyboardInset);
    window.addEventListener("orientationchange", updateKeyboardInset);

    return () => {
      viewport.removeEventListener("resize", updateKeyboardInset);
      viewport.removeEventListener("scroll", updateKeyboardInset);
      window.removeEventListener("orientationchange", updateKeyboardInset);
    };
  }, []);
  
  const handleOpenMoveModal = () => {
    const currentIds = selectedIdsRef.current;
    const idsToMove = Array.from(currentIds);
    setCapturedMoveIds(idsToMove);
    setMoveItemsOpen(true);
    setEditModalOpen(true);
  };
  
  const handleMoveSuccess = () => {
    clearSelection();
    setCapturedMoveIds([]);
    setMoveItemsOpen(false);
    setEditModalOpen(false);
  };
  
  const handleOpenDeleteDialog = () => {
    // Use ref to always get the latest selectedIds (avoids stale closure)
    const currentIds = selectedIdsRef.current;
    setCapturedDeleteIds(Array.from(currentIds));
    setDeleteItemsOpen(true);
  };
  
  const handleDeleteSuccess = () => {
    clearSelection();
    setCapturedDeleteIds([]);
    setDeleteItemsOpen(false);
  };

  const rootPages = ["/", "/inventory", "/low-stock", "/logs", "/settings"];
  const isAtRoot = rootPages.includes(location);


  useSwipeBack({
    onSwipeAtRoot: () => undefined,
    isAtRoot,
    edgeWidth: 50,
    minSwipeDistance: 60,
  });

  // Editing follows the person's Inventory role (view = viewer, edit = technician, manage = admin); there is
  // no edit lock any more (cut list A3). Select mode picks rows for Move, Delete and Batch edit, and shows the
  // rename, recolor, reorder and delete controls for folders.
  const canEdit = !!user && user.role !== "viewer";
  const hasSelection = location === "/" || location.startsWith("/location");
  const canAdd = canEdit && (!!addActionHandler?.onAdd || location === "/inventory");
  const handleAdd = () => {
    if (addActionHandler?.onAdd) {
      addActionHandler.onAdd();
    } else if (location === "/inventory") {
      setAddLocationOpen(true);
    }
  };

  // Pages without items to pick leave select mode.
  useEffect(() => {
    if (!hasSelection && selectMode) setSelectMode(false);
  }, [hasSelection, selectMode, setSelectMode]);

  return (
    <div className="min-h-dvh bg-background flex flex-col max-md:h-[calc(100dvh-3.5rem-env(safe-area-inset-top)-var(--shell-accessory-bottom)-64px)] max-md:min-h-0">
      {/* ProTech OS (plan 5.11): the app's second sidebar and phone header became the shared module tabs; the
          locations are on the Inventory page. */}
      <ModuleTabs
        fixedPhoneTabs={3}
        className="mb-0 bg-background px-2 sm:px-4"
        label="Inventory sections"
        moreLabel="More"
        more={[{
          href: "/settings", active: false, label: "Export inventory CSV", icon: Download,
          hidden: user?.role !== "admin", testId: "action-export-inventory", onSelect: exportCSV,
        }]}
        tabs={[
          { href: "/inventory", label: "Inventory", icon: Package, testId: "nav-inventory", active: location === "/inventory" || location.startsWith("/location") },
          { href: "/", label: "Search", icon: Search, testId: "nav-search", active: location === "/" },
          { href: "/low-stock", label: "Low stock", icon: TrendingDown, testId: "nav-low stock" },
          { href: "/logs", label: "Logs", icon: FileText, testId: "nav-logs" },
          { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
        ]}
      />

      {/* Main Content */}
      {/* Room below the content for the floating search / edit buttons, so they never cover the last rows. */}
      <main ref={scrollArea} className="flex-1 flex flex-col min-h-0 overflow-x-hidden max-md:overflow-y-auto max-md:pb-3 pb-28 lg:pb-24">
        {children}
      </main>

      {/* Desktop Floating Nav Bar - mirrors mobile bottom nav */}
      <div className="hidden lg:flex fixed bottom-6 right-6 z-40 items-center gap-3">
        <AnimatePresence mode="wait" initial={false}>
          {selectMode && (
            <motion.div
              key="desktop-action-bar"
              initial={{ opacity: 0, x: 20, scale: 0.9 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 20, scale: 0.9 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="flex items-center gap-2 bg-background/80 backdrop-blur-xl border rounded-full px-2 py-1.5 shadow-lg"
              data-testid="desktop-action-bar"
            >
              <button
                onClick={handleOpenMoveModal}
                disabled={selectedCount === 0}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                  selectedCount === 0
                    ? "text-muted-foreground/50 cursor-not-allowed"
                    : "bg-primary/10 border border-primary/20 text-primary hover:bg-primary/20"
                )}
                data-testid="desktop-nav-move"
              >
                <FolderInput className="w-4 h-4" />
                <span className="font-medium">Move ({selectedCount})</span>
              </button>
              <button
                onClick={handleOpenDeleteDialog}
                disabled={selectedCount === 0}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                  selectedCount === 0
                    ? "text-muted-foreground/50 cursor-not-allowed"
                    : "bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                )}
                data-testid="desktop-nav-delete"
              >
                <Trash2 className="w-4 h-4" />
                <span className="font-medium">Delete ({selectedCount})</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {canAdd && (
          <button
            onClick={handleAdd}
            className="w-14 h-14 rounded-full bg-primary shadow-lg flex items-center justify-center"
            aria-label="Add"
            data-testid="button-add-new-desktop"
          >
            <Plus className="w-6 h-6 text-primary-foreground" />
          </button>
        )}

        {canEdit && hasSelection && (
          <button
            onClick={() => setSelectMode(!selectMode)}
            className={cn(
              "w-14 h-14 rounded-full flex items-center justify-center cursor-pointer transition-all duration-200 ease-out shadow-lg",
              selectMode
                ? "bg-sky-500 text-white shadow-[0_8px_20px_-4px_rgba(14,165,233,0.5)]"
                : "bg-muted text-muted-foreground"
            )}
            aria-label={selectMode ? "Done" : "Select and organize"}
            aria-pressed={selectMode}
            data-testid="button-select-mode-desktop"
          >
            <ListChecks className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Mobile Floating Bottom Nav */}
      <AnimatePresence>
        {!isEditModalOpen && (
          <motion.nav
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            data-floating-bar
            className="lg:hidden fixed left-4 right-4 z-[60] flex items-center justify-center gap-3"
            style={{
              // The phone bar's accessory: just above it (--shell-accessory-bottom, D-50).
              bottom: mobileKeyboardInset > 0 ? mobileKeyboardInset + 12 : 'var(--shell-accessory-bottom)',
              transition: "bottom 160ms ease-out",
            }}
          >
            {/* Add button - left side */}
            {canAdd && (
              <button
                onClick={handleAdd}
                className="w-12 h-12 rounded-full bg-primary shadow-lg flex items-center justify-center shrink-0"
                aria-label="Add"
                data-testid="button-add-new"
              >
                <Plus className="w-5 h-5 text-primary-foreground" />
              </button>
            )}

            {/* Center search shortcut */}
            <div 
              className="glass rounded-full h-12 flex-1 max-w-[240px] flex items-center p-1 relative overflow-hidden"
              style={{ willChange: "transform" }}
            >
              {!selectMode ? (
                <div className="relative h-full w-full">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    value={mobileSearchQuery}
                    onFocus={() => {
                      if (location !== "/") navigate("/");
                    }}
                    onChange={(event) => handleMobileSearchChange(event.target.value)}
                    placeholder="Search inventory..."
                    className="h-full border-0 bg-transparent py-0 pl-9 pr-3 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                    data-testid="input-mobile-search"
                  />
                </div>
              ) : (
                  /* Action buttons - shown in select mode */
                  <motion.div
                    key="action-bar"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.1, ease: "easeOut" }}
                    className="flex items-center w-full gap-1"
                    style={{ willChange: "opacity" }}
                  >
                    <button
                      onClick={handleOpenMoveModal}
                      disabled={selectedCount === 0}
                      className={cn(
                        "flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                        selectedCount === 0 
                          ? "text-muted-foreground/50 cursor-not-allowed" 
                          : "bg-black/10 dark:bg-white/10 border border-black/10 dark:border-white/10 text-foreground hover:bg-black/15 dark:hover:bg-white/15"
                      )}
                      data-testid="mobile-nav-move"
                    >
                      <span className="font-medium">Move ({selectedCount})</span>
                    </button>
                    <button
                      onClick={handleOpenDeleteDialog}
                      disabled={selectedCount === 0}
                      className={cn(
                        "flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-full transition-colors text-sm",
                        selectedCount === 0 
                          ? "text-muted-foreground/50 cursor-not-allowed" 
                          : "bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                      )}
                      data-testid="mobile-nav-delete"
                    >
                      <span className="font-medium">Delete ({selectedCount})</span>
                    </button>
                  </motion.div>
              )}
            </div>
        
        {/* Select mode - right side */}
        {canEdit && hasSelection && (
          <button
            onClick={() => setSelectMode(!selectMode)}
            className={cn(
              "w-12 h-12 rounded-full flex items-center justify-center cursor-pointer shrink-0 transition-all duration-200 ease-out",
              selectMode
                ? "bg-sky-500 text-white shadow-[0_8px_20px_-4px_rgba(14,165,233,0.5)] backdrop-blur-xl backdrop-saturate-[1.8] border border-white/20"
                : "glass text-muted-foreground"
            )}
            aria-label={selectMode ? "Done" : "Select and organize"}
            aria-pressed={selectMode}
            data-testid="button-select-mode"
          >
            <ListChecks className="w-5 h-5" />
          </button>
        )}
          </motion.nav>
        )}
      </AnimatePresence>
      
      <AddItemModal open={isAddItemOpen} onOpenChange={(open) => !open && closeAddItem()} />

      <AddLocationModal open={addLocationOpen} onOpenChange={setAddLocationOpen} />
      
      <MoveItemsModal
        open={moveItemsOpen}
        onOpenChange={(open) => {
          setMoveItemsOpen(open);
          setEditModalOpen(open);
        }}
        itemIds={capturedMoveIds}
        currentFolderId=""
        onSuccess={handleMoveSuccess}
      />
      
      <DeleteItemsDialog
        open={deleteItemsOpen}
        onOpenChange={setDeleteItemsOpen}
        itemIds={capturedDeleteIds}
        onSuccess={handleDeleteSuccess}
      />
    </div>
  );
}
