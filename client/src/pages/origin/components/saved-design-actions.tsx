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
  const confirm = canEdit && confirming;
  return (
    <div role="group" aria-label={name} className="ml-auto flex shrink-0 items-center gap-0.5">
      {!confirm && onOpen && (
        <Button type="button" size="sm" variant="ghost" iconOnly="below-sm" tone="muted" inset="compact" title="Open" aria-label="Open"
          onClick={onOpen} data-testid={`button-open-${key}`}>
          <FolderOpen /><span className="hidden sm:inline">Open</span>
        </Button>
      )}
      {canEdit && !confirm && (
        <Button type="button" size="sm" variant="ghost" title="Duplicate" aria-label="Duplicate"
          iconOnly={onOpen ? "below-sm" : "always"} tone="muted" inset="compact"
          onClick={onDuplicate} disabled={duplicating} aria-busy={duplicating} data-testid={`button-duplicate-${key}`}>
          {duplicating ? <Loader2 className="animate-spin" /> : <Copy />}
          {onOpen && <span className="hidden sm:inline">Duplicate</span>}
        </Button>
      )}
      {confirm && (
        <Button type="button" size="sm" variant="destructive" inset="compact"
          onClick={onDelete} data-testid={`button-confirm-delete-${key}`}>Delete</Button>
      )}
      {/* A second tap in the trash icon's position cancels instead of confirming. */}
      {canEdit && (
        <Button type="button" variant="ghost" size="sm" inset="compact"
          iconOnly={confirm ? undefined : "always"} tone={confirm ? undefined : "quiet-delete"}
          aria-label={confirm ? "Cancel" : "Delete"} title={confirm ? "Cancel" : "Delete"}
          onClick={() => onConfirmChange(confirm ? null : id)}
          data-testid={confirm ? undefined : `button-delete-${key}`}>
          {confirm ? "Cancel" : <Trash2 />}
        </Button>
      )}
    </div>
  );
}
