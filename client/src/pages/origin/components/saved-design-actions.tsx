import { Copy, FolderOpen, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type SavedDesignActionsProps = {
  id: number;
  name: string;
  canEdit: boolean;
  confirming: boolean;
  duplicating: boolean;
  onOpen?: () => void;
  onDuplicate: () => void;
  onConfirmChange: (id: number | null) => void;
  onDelete: () => void;
};

/** The dashboard offers Open explicitly. In the picker the whole name opens the design. */
export function SavedDesignActions({
  id, name, canEdit, confirming, duplicating, onOpen, onDuplicate, onConfirmChange, onDelete,
}: SavedDesignActionsProps) {
  if (!onOpen && !canEdit) return null;
  const key = (onOpen ? "project-" : "config-") + id;
  const action = "size-8 min-h-0 px-0 text-ink-muted sm:w-auto sm:px-2";
  const confirm = canEdit && confirming;
  return (
    <div role="group" aria-label={name} className="ml-auto flex shrink-0 items-center gap-0.5">
      {!confirm && onOpen && (
        <Button type="button" size="sm" variant="ghost" className={action} title="Open" aria-label="Open"
          onClick={onOpen} data-testid={`button-open-${key}`}>
          <FolderOpen /><span className="hidden sm:inline">Open</span>
        </Button>
      )}
      {canEdit && !confirm && (
        <Button type="button" size="sm" variant="ghost" title="Duplicate" aria-label="Duplicate"
          className={onOpen ? action : "size-8 min-h-0 px-0 text-ink-muted"}
          onClick={onDuplicate} disabled={duplicating} aria-busy={duplicating} data-testid={`button-duplicate-${key}`}>
          {duplicating ? <Loader2 className="animate-spin" /> : <Copy />}
          {onOpen && <span className="hidden sm:inline">Duplicate</span>}
        </Button>
      )}
      {confirm && (
        <Button type="button" size="sm" variant="destructive" className="px-2"
          onClick={onDelete} data-testid={`button-confirm-delete-${key}`}>Delete</Button>
      )}
      {/* A second tap in the trash icon's position cancels instead of confirming. */}
      {canEdit && (
        <Button type="button" variant="ghost" size={confirm ? "sm" : "icon"}
          className={confirm ? "px-2" : "size-8 text-ink-muted hover:text-destructive"}
          aria-label={confirm ? "Cancel" : "Delete"} title={confirm ? "Cancel" : "Delete"}
          onClick={() => onConfirmChange(confirm ? null : id)}
          data-testid={confirm ? undefined : `button-delete-${key}`}>
          {confirm ? "Cancel" : <Trash2 />}
        </Button>
      )}
    </div>
  );
}
