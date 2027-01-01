import { PageTools } from "@/shell/PageTools";
import { createContext, ReactNode, useState, useEffect, useRef } from "react";
import { useLocation, useRoute, useSearch } from "wouter";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { useAddAction } from "@/pages/inventory-app/lib/add-action-context";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";
import { useEditModal, useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import { Button } from "@/components/ui/button";
import { useInventoryExport } from "@/pages/inventory-app/hooks/use-inventory-export";
import { useIsPhone } from "@/components/ds/use-phone";
import { ModuleTabs, type ModuleTab } from "@/components/page-chrome";
import { Download, Boxes, FolderCog, FileText, Settings, ListChecks, TrendingDown, Plus, FolderInput, Trash2 } from "lucide-react";
import { InventoryPathLayer } from "../inventory/inventory-path";
import { AddLocationModal } from "@/pages/inventory-app/components/inventory/add-location-modal";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { DeleteItemsDialog } from "@/pages/inventory-app/components/inventory/delete-items-dialog";
import { AddItemModal } from "@/pages/inventory-app/components/inventory/add-item-modal";

interface MainLayoutProps {
  children: ReactNode;
}

// Each page owns its query and renders into the shared toolbar beside selection actions.
export const FolderSearchSlot = createContext<HTMLDivElement | null>(null);

export function MainLayout({ children }: MainLayoutProps) {
  const [path] = useLocation();
  const query = useSearch();
  // Staging uses the OS header and dock. Cancel Inventory's edge-to-edge margin on this list only.
  if (/^\/staging\/?$/.test(path) && !new URLSearchParams(query).get('projectId')) {
    return <div className="p-4 sm:p-6">{children}</div>;
  }
  return <InventoryLayout>{children}</InventoryLayout>;
}

function InventoryLayout({ children }: MainLayoutProps) {
  const { user } = useAuth();
  const phone = useIsPhone();
  const exportCSV = useInventoryExport();
  const { selectMode, setSelectMode, selectedIds, clearSelection, selectedCount } = useSelection();
  const { handler: addActionHandler } = useAddAction();
  const { isAddItemOpen, closeAddItem } = useAddItem();
  const { isEditModalOpen } = useEditModal();
  const setEditModalOpen = useEditModalReporter();
  const [location] = useLocation();
  const [inFolder] = useRoute("/location/:locationId/:folderId");
  const [folderSlot, setFolderSlot] = useState<HTMLDivElement | null>(null);
  const scrollArea = useRef<HTMLElement>(null);
  useEffect(() => {
    scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [location]);
  const [addLocationOpen, setAddLocationOpen] = useState(false);
  const [moveItemsOpen, setMoveItemsOpen] = useState(false);
  const [deleteItemsOpen, setDeleteItemsOpen] = useState(false);
  const [capturedMoveIds, setCapturedMoveIds] = useState<string[]>([]);
  const [capturedDeleteIds, setCapturedDeleteIds] = useState<string[]>([]);
  // Keep a ref to always have the latest selectedIds (avoids stale closure issues)
  const selectedIdsRef = useRef<Set<string>>(selectedIds);
  selectedIdsRef.current = selectedIds;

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

  const sections: ModuleTab[] = [
    { href: "/", label: "Inventory", icon: Boxes, testId: "nav-search", active: location === "/" || location === "/reservations" || location === "/staging" || location.startsWith("/catalog/") },
    { href: "/low-stock", label: "Low stock", icon: TrendingDown, testId: "nav-low stock", active: location.startsWith("/low-stock") },
  ];
  const addLabel = addActionHandler?.label || (location === "/inventory" ? "Add location" : "Add item");
  const actions = canEdit && (canAdd || hasSelection) && <>
    {selectMode && hasSelection && <>
      <Button variant="ghost" size={phone ? "icon" : "sm"} onClick={handleOpenMoveModal} disabled={!selectedCount}
        aria-label={`Move (${selectedCount})`} data-testid={phone ? "mobile-nav-move" : "desktop-nav-move"}>
        <FolderInput className="size-4" />{!phone && `Move (${selectedCount})`}
      </Button>
      <Button variant="ghost" size={phone ? "icon" : "sm"} onClick={handleOpenDeleteDialog} disabled={!selectedCount}
        aria-label={`Delete (${selectedCount})`} data-testid={phone ? "mobile-nav-delete" : "desktop-nav-delete"}>
        <Trash2 className="size-4 text-danger" />{!phone && `Delete (${selectedCount})`}
      </Button>
    </>}
    {canAdd && !selectMode && <Button size="icon" onClick={handleAdd} aria-label={addLabel} title={addLabel}
      data-testid={phone ? "button-add-new" : "button-add-new-desktop"}>
      <Plus className="size-4" />
    </Button>}
    {hasSelection && <Button variant="ghost" size={selectMode ? "sm" : "icon"} onClick={() => setSelectMode(!selectMode)}
      aria-label={selectMode ? "Done" : "Select and organize"} aria-pressed={selectMode}
      data-testid={phone ? "button-select-mode" : "button-select-mode-desktop"}>
      {selectMode ? "Done" : <ListChecks className="size-4" />}
    </Button>}
  </>;

  return (
    <div className="flex flex-col bg-background">
      <ModuleTabs label="Inventory sections" moreLabel="More" tabs={sections} more={[
        { href: "/logs", label: "Logs", icon: FileText, testId: "nav-logs" },
        { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
        { href: "/inventory", label: "Manage locations", icon: FolderCog, testId: "nav-inventory",
          hidden: user?.role !== "admin" || (location !== "/settings" && location !== "/inventory" && !location.startsWith("/location")),
          active: location === "/inventory" || location.startsWith("/location") },
        { href: "/settings", active: false, label: "Export inventory CSV", icon: Download,
          hidden: location === "/settings" || user?.role !== "admin", testId: "action-export-inventory", onSelect: exportCSV },
      ]} />
      {!isEditModalOpen && <PageTools
        searchWidth="wide"
        search={!selectMode && (inFolder || location === "/") && <div className="min-w-0 flex-1" ref={setFolderSlot} />}
        action={actions}
      />}
      <main
        ref={scrollArea}
        className={`inventory-content flex flex-1 flex-col min-h-0 overflow-x-clip ${(location === "/" || location === "/reservations") ? "" : "md:overflow-x-hidden"}`}
      >
        <FolderSearchSlot.Provider value={folderSlot}>
          <InventoryPathLayer enabled={phone && location.startsWith("/location/")} content={scrollArea}>
            {children}
          </InventoryPathLayer>
        </FolderSearchSlot.Provider>
      </main>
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
