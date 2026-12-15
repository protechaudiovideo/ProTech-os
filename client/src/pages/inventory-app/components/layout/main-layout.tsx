import { createPortal } from "react-dom";
import { createContext, ReactNode, useState, useEffect, useLayoutEffect, useRef } from "react";
import { useSwipeBack } from "@/pages/inventory-app/hooks/use-swipe-back";
import { Link, useLocation, useRoute } from "wouter";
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
import { useIsPhone } from "@/components/ds/use-phone";
import { ModuleTabs, type ModuleTab } from "@/components/page-chrome";
import type { Location, Item } from "@shared/schema/inventory";
import {
  Download,
  Boxes,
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
import { InventoryPathLayer } from "../inventory/inventory-path";
import { AddLocationModal } from "@/pages/inventory-app/components/inventory/add-location-modal";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { DeleteItemsDialog } from "@/pages/inventory-app/components/inventory/delete-items-dialog";
import { AddItemModal } from "@/pages/inventory-app/components/inventory/add-item-modal";

interface MainLayoutProps {
  children: ReactNode;
}

// A folder owns its query. On small screens it renders its field in the dock instead
// of competing with the inventory-wide search, which is always available in Search.
export const FolderSearchSlot = createContext<HTMLDivElement | null>(null);

export function MainLayout({ children }: MainLayoutProps) {
  const { user } = useAuth();
  const phone = useIsPhone();
  const exportCSV = useInventoryExport();
  const { selectMode, setSelectMode, selectedIds, clearSelection, selectedCount } = useSelection();
  const { handler: addActionHandler } = useAddAction();
  const { isAddItemOpen, closeAddItem } = useAddItem();
  const { isEditModalOpen } = useEditModal();
  const setEditModalOpen = useEditModalReporter();
  const [location, navigate] = useLocation();
  const [inFolder] = useRoute("/location/:locationId/:folderId");
  const [folderSlot, setFolderSlot] = useState<HTMLDivElement | null>(null);
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 64rem)").matches);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 64rem)");
    const changed = () => setDesktop(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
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
  const dock = useRef<HTMLElement>(null);
  const showDock = !desktop && !isEditModalOpen && location !== "/settings";
  const [keyboardGap, setKeyboardGap] = useState<number>();
  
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

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const bar = dock.current;
    if (!viewport || !bar || selectMode) {
      setKeyboardGap(undefined);
      return;
    }

    // Only the two dock searches follow the keyboard. A quantity editor, a
    // backgrounded tab or a stale viewport event must not lift the whole bar.
    const reset = () => setKeyboardGap(undefined);
    const update = () => {
      const field = document.activeElement;
      const inset = window.innerHeight - viewport.height - viewport.offsetTop;
      if (field instanceof HTMLInputElement && bar.contains(field) && viewport.scale === 1 && inset > 120) {
        setKeyboardGap(Math.round(inset) + 12);
      } else {
        reset();
      }
    };

    update();
    bar.addEventListener("focusin", update);
    bar.addEventListener("focusout", reset);
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    window.addEventListener("pagehide", reset);
    window.addEventListener("pageshow", update);
    return () => {
      bar.removeEventListener("focusin", update);
      bar.removeEventListener("focusout", reset);
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("pagehide", reset);
      window.removeEventListener("pageshow", update);
    };
  }, [location, showDock, selectMode]);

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

  const browsing = location === "/inventory" || location === "/reservations" || location.startsWith("/location");
  const sections: ModuleTab[] = [
    { href: "/inventory", label: "Inventory", icon: Boxes, testId: "nav-inventory", active: browsing, hidden: phone },
    { href: "/", label: phone ? "Inventory" : "Search", icon: Search, testId: "nav-search", active: location === "/" || (phone && browsing) },
    { href: "/low-stock", label: "Low stock", icon: TrendingDown, testId: "nav-low stock" },
    { href: "/logs", label: "Logs", icon: FileText, testId: "nav-logs" },
    { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
  ];
  const visibleCount = phone ? 3 : sections.length;

  return (
    <div className="flex flex-col bg-background md:min-h-dvh">
      <ModuleTabs
        className="inventory-sections mb-0 bg-background px-2 sm:px-4"
        label="Inventory sections"
        moreLabel="More"
        tabs={sections.slice(0, visibleCount)}
        end={desktop && user?.role === "admin" && (
          <button type="button" className="flex min-h-10 items-center gap-1.5 whitespace-nowrap text-sm font-medium text-primary" onClick={() => exportCSV()} data-testid="action-export-inventory">
            <Download className="size-4" /> Export CSV
          </button>
        )}
        more={[...sections.slice(visibleCount), {
          href: "/settings", active: false, label: "Export inventory CSV", icon: Download,
          hidden: desktop || user?.role !== "admin", testId: "action-export-inventory", onSelect: exportCSV,
        }]}
      />

      {/* On phones the document scrolls under search. Only the final row needs clearance. */}
      <main
        ref={scrollArea}
        className="inventory-content flex flex-1 flex-col min-h-0 overflow-x-clip md:overflow-x-hidden md:pb-28 lg:pb-24"
        style={keyboardGap ? { paddingBottom: keyboardGap + 64 } : undefined}
      >
        <FolderSearchSlot.Provider value={desktop ? null : folderSlot}>
          <InventoryPathLayer enabled={phone && (location === "/" || location.startsWith("/location/"))} content={scrollArea}>
            {children}
          </InventoryPathLayer>
        </FolderSearchSlot.Provider>
      </main>

      {/* Desktop actions */}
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
            aria-label={addActionHandler?.label || "Add location"}
            title={addActionHandler?.label || "Add location"}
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

      {/* Use the OS bar's body-level frame. Neither the page's scroll layer
          nor an inherited accessory offset can reposition Inventory search. */}
      {showDock && createPortal(
        <div className="shell-bar inventory-dock lg:hidden" style={{ paddingBottom: keyboardGap }}>
          <nav
            ref={dock}
            data-floating-bar
            aria-label="Inventory actions"
            className={cn(
              "pointer-events-auto h-12 w-full items-center justify-center gap-3",
              // Keep the middle track centered when just one action is available.
              canEdit && (canAdd || hasSelection) ? "grid grid-cols-[3rem_minmax(0,240px)_3rem]" : "flex",
            )}
          >
            {/* Add button - left side */}
            {canAdd && (
              <button
                onClick={handleAdd}
                className="w-12 h-12 rounded-full bg-primary shadow-lg flex items-center justify-center shrink-0"
                aria-label={addActionHandler?.label || "Add location"}
                data-testid="button-add-new"
              >
                <Plus className="w-5 h-5 text-primary-foreground" />
              </button>
            )}

            {/* Center search shortcut */}
            <div 
              className="glass col-start-2 min-w-0 rounded-full h-12 flex-1 max-w-[240px] flex items-center p-1 relative overflow-hidden"
              style={{ willChange: "transform" }}
            >
              {!selectMode && inFolder ? (
                <div className="h-full w-full" ref={setFolderSlot} />
              ) : !selectMode ? (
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
                        "flex-1 flex items-center justify-center whitespace-nowrap px-1 py-2 rounded-full transition-colors text-sm max-[375px]:text-xs",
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
                        "flex-1 flex items-center justify-center whitespace-nowrap px-1 py-2 rounded-full transition-colors text-sm max-[375px]:text-xs",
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
          </nav>
        </div>,
        document.body
      )}
      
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
