// Select mode's bottom action bar (D-45: "Bulk actions come from a Select button in the page header"). While select
// mode is on, rows have checkbox leads and this bar docks above the phone tab bar (a floating bar at the bottom right
// on desktop) with the bulk actions: Move, Edit (batch edit) and Delete, plus Up and Down when one item is picked in
// a manually ordered folder. It renders in a portal so the page's slide animation never moves it.
import { useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, FolderInput, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Item } from "@shared/schema/inventory";
import { useSelection } from "@/pages/inventory-app/lib/selection-context";
import { MoveItemsModal } from "@/pages/inventory-app/components/inventory/move-items-modal";
import { DeleteItemsDialog } from "@/pages/inventory-app/components/inventory/delete-items-dialog";
import { BatchEditModal } from "@/pages/inventory-app/components/inventory/batch-edit-modal";

export interface SelectBarProps {
  /** The items on the page that can be picked (batch edit reads their categories). */
  items: Item[];
  /** The folder the page shows, if any (Move leaves it out of the targets). */
  currentFolderId?: string;
  /** Move the one picked item up or down (manual order only). */
  reorder?: { up?: () => void; down?: () => void };
}

export function SelectBar({ items, currentFolderId = "", reorder }: SelectBarProps) {
  const { selectMode, selectedIds, clearSelection } = useSelection();
  const [open, setOpen] = useState<null | "move" | "delete" | "edit">(null);
  const [captured, setCaptured] = useState<string[]>([]);
  if (!selectMode) return null;
  const count = selectedIds.size;
  const picked = items.filter((i) => selectedIds.has(i.id));
  const start = (what: "move" | "delete" | "edit") => {
    setCaptured(Array.from(selectedIds));
    setOpen(what);
  };
  const done = () => {
    clearSelection();
    setOpen(null);
  };

  return (
    <>
      {createPortal(
        <div
          className="fixed inset-x-0 z-40 border-t border-line bg-surface/95 px-4 pt-2 shadow-sheet backdrop-blur md:inset-x-auto md:right-6 md:bottom-6 md:rounded-2xl md:border md:px-3 md:pb-2"
          style={{ bottom: "var(--shell-bottom-inset)", paddingBottom: "max(8px, var(--shell-bottom-safe))" }}
          data-testid="select-bar"
          role="toolbar"
          aria-label="Selected items"
        >
          <p className="pb-1 text-center text-small text-ink-muted md:text-left" aria-live="polite" data-testid="text-selected-count">
            {count === 0 ? "Tap items to select them" : `${count} item${count === 1 ? "" : "s"} selected`}
          </p>
          <div className="flex items-center gap-2">
            {reorder && count === 1 && (
              <>
                <Button variant="outline" className="min-h-11 px-3" onClick={reorder.up} disabled={!reorder.up} aria-label="Move up" data-testid="select-bar-up"><ArrowUp /></Button>
                <Button variant="outline" className="min-h-11 px-3" onClick={reorder.down} disabled={!reorder.down} aria-label="Move down" data-testid="select-bar-down"><ArrowDown /></Button>
              </>
            )}
            <Button variant="secondary" className="min-h-11 flex-1" disabled={count === 0} onClick={() => start("move")} data-testid="select-bar-move"><FolderInput />Move</Button>
            <Button variant="secondary" className="min-h-11 flex-1" disabled={count === 0} onClick={() => start("edit")} data-testid="button-batch-edit"><Pencil />Edit</Button>
            <Button variant="destructive" className="min-h-11 flex-1" disabled={count === 0} onClick={() => start("delete")} data-testid="select-bar-delete"><Trash2 />Delete</Button>
          </div>
        </div>,
        document.body,
      )}
      <MoveItemsModal
        open={open === "move"}
        onOpenChange={(o) => setOpen(o ? "move" : null)}
        itemIds={captured}
        currentFolderId={currentFolderId}
        onSuccess={done}
      />
      <DeleteItemsDialog open={open === "delete"} onOpenChange={(o) => setOpen(o ? "delete" : null)} itemIds={captured} onSuccess={done} />
      <BatchEditModal open={open === "edit"} onOpenChange={(o) => setOpen(o ? "edit" : null)} selectedItems={picked} onComplete={done} />
    </>
  );
}

/** Room under the page's last row while the bar is up, so it never covers it. */
export function SelectBarSpacer() {
  const { selectMode } = useSelection();
  return selectMode ? <div aria-hidden className="h-28 md:h-20" /> : null;
}
