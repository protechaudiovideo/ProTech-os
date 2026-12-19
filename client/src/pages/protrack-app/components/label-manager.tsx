import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label as FormLabel } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import { useToast } from "@/hooks/use-toast";
import { Tags, Plus, Trash2 } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import type { Label } from "@shared/schema/protrack";

const PRESET_COLORS = [
  "#ef4444", "#f97316", "#f59e0b", "#84cc16", "#22c55e",
  "#14b8a6", "#06b6d4", "#3b82f6", "#6366f1", "#8b5cf6",
  "#a855f7", "#d946ef", "#ec4899", "#f43f5e",
];

interface LabelFormProps {
  label?: Label;
  onSuccess: () => void;
  onCancel: () => void;
}

function LabelForm({ label, onSuccess, onCancel }: LabelFormProps) {
  const { toast } = useToast();
  const [name, setName] = useState(label?.name || "");
  const [color, setColor] = useState(label?.color || PRESET_COLORS[8]);

  const createMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/labels", { name, color });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
      onSuccess();
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to create label.", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("PATCH", `/api/labels/${label!.id}`, { name, color });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
      onSuccess();
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to update label.", variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    
    if (label?.id) {
      updateMutation.mutate();
    } else {
      createMutation.mutate();
    }
  };

  const isPending = createMutation.isPending || updateMutation.isPending;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <FormLabel htmlFor="label-name">Name</FormLabel>
        <Input
          id="label-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Work, Personal, Gift"
          data-testid="input-label-name"
        />
      </div>
      
      <div className="space-y-2">
        <FormLabel>Color</FormLabel>
        <div className="flex flex-wrap gap-2">
          {PRESET_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`h-8 w-8 rounded-md border-2 transition-all ${
                color === c ? "border-foreground scale-110" : "border-transparent"
              }`}
              style={{ backgroundColor: c }}
              onClick={() => setColor(c)}
              data-testid={`button-color-${c.replace("#", "")}`}
            />
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2 pt-2">
        <div 
          className="h-6 px-2 rounded text-sm flex items-center"
          style={{ backgroundColor: `${color}20`, color }}
        >
          {name || "Preview"}
        </div>
      </div>

      <DialogFooter className="pt-4">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={isPending || !name.trim()}>
          {label?.id ? "Update" : "Create"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function LabelManager() {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingLabel, setEditingLabel] = useState<Label | null>(null);

  const { data: labels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const deleteMutation = useMutation({
    mutationFn: async (labelId: string) => {
      await apiRequest("DELETE", `/api/labels/${labelId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to delete label.", variant: "destructive" });
    },
  });

  return (
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="button-manage-labels">
          <Tags className="h-4 w-4 mr-2" />
          Manage Labels
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Manage Labels</DialogTitle>
        </DialogHeader>
        
        {editingLabel !== null ? (
          <LabelForm
            label={editingLabel || undefined}
            onSuccess={() => setEditingLabel(null)}
            onCancel={() => setEditingLabel(null)}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {labels.map((label) => (
                <div key={label.id} className="flex items-center gap-1">
                  <LabelBadge label={label} />
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Edit label ${label.name}`}>
                        <EditIcon />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-2" align="start">
                      <div className="flex gap-1">
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          onClick={() => setEditingLabel(label)}
                        >
                          <EditIcon className="mr-1" />
                          Edit
                        </Button>
                        <Button 
                          variant="ghost" 
                          size="sm"
                          className="text-destructive hover:text-destructive"
                          onClick={() => deleteMutation.mutate(label.id)}
                        >
                          <Trash2 className="h-3 w-3 mr-1" />
                          Delete
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
              ))}
              {labels.length === 0 && (
                <p className="text-sm text-muted-foreground">No labels yet. Create one to get started.</p>
              )}
            </div>

            <Button 
              variant="outline" 
              className="w-full"
              onClick={() => setEditingLabel({} as Label)}
              data-testid="button-create-label"
            >
              <Plus className="h-4 w-4 mr-2" />
              Create New Label
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface PackageLabelSelectorProps {
  packageId: string;
  packageLabels: Label[];
  packageCarrier?: string;
  packageName?: string;
  nameManuallyEdited?: boolean;
  onLabelsChange: () => void;
  onPackageNameChange?: (newName: string) => void;
}

export function PackageLabelSelector({ packageId, packageLabels, packageCarrier, packageName, nameManuallyEdited, onLabelsChange, onPackageNameChange }: PackageLabelSelectorProps) {
  const { toast } = useToast();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [showInlineForm, setShowInlineForm] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState(PRESET_COLORS[8]);

  const { data: allLabels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  // Check if we can auto-rename the package when applying a label
  // Only rename if the name has NOT been manually edited by the user
  const canAutoRenameName = () => {
    // If user has manually edited the name, never auto-rename
    if (nameManuallyEdited || packageName?.trim()) return false;
    // For Amazon packages, never auto-rename (they have item names from emails)
    if (packageCarrier === 'amazon') return false;
    return true;
  };

  const labelConflict = (error: Error) => {
    if (!("status" in error) || error.status !== 409) return false;
    setPopoverOpen(false);
    setShowInlineForm(false);
    void queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
    toast({ title: "This package already has a label", description: "Remove it before adding another." });
    return true;
  };

  const createAndAddLabelMutation = useMutation({
    mutationFn: async ({ name, color }: { name: string; color: string }) => {
      const res = await apiRequest("POST", "/api/labels", { name, color });
      const newLabel = await res.json();
      await apiRequest("POST", `/api/packages/${packageId}/labels/${newLabel.id}`);
      // Only update name if not manually edited and not an Amazon package
      if (canAutoRenameName()) {
        const newName = `${name} Package`;
        await apiRequest("PATCH", `/api/packages/${packageId}`, { name: newName, nameManuallyEdited: false });
        return newName;
      }
      return null;
    },
    onSuccess: (newName: string | null) => {
      onLabelsChange();
      queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      if (onPackageNameChange && newName) {
        onPackageNameChange(newName);
      }
      setNewLabelName("");
      setShowInlineForm(false);
      setPopoverOpen(false);
    },
    onError: (error: Error) => {
      if (labelConflict(error)) return;
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to create label.", variant: "destructive" });
    },
  });

  const addLabelMutation = useMutation({
    mutationFn: async ({ labelId, labelName }: { labelId: string; labelName: string }) => {
      await apiRequest("POST", `/api/packages/${packageId}/labels/${labelId}`);
      // Only update name if not manually edited and not an Amazon package
      if (canAutoRenameName()) {
        const newName = `${labelName} Package`;
        await apiRequest("PATCH", `/api/packages/${packageId}`, { name: newName, nameManuallyEdited: false });
        return newName;
      }
      return null;
    },
    onSuccess: (newName: string | null) => {
      onLabelsChange();
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      if (onPackageNameChange && newName) {
        onPackageNameChange(newName);
      }
    },
    onError: (error: Error) => {
      if (labelConflict(error)) return;
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to add label.", variant: "destructive" });
    },
  });

  const removeLabelMutation = useMutation({
    mutationFn: async (labelId: string) => {
      await apiRequest("DELETE", `/api/packages/${packageId}/labels/${labelId}`);
    },
    onSuccess: () => {
      onLabelsChange();
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        window.location.href = "/login";
        return;
      }
      toast({ title: "Error", description: "Failed to remove label.", variant: "destructive" });
    },
  });

  const label = packageLabels[0];
  if (label) {
    return <LabelBadge label={label} size="sm" onRemove={() => removeLabelMutation.mutate(label.id)} />;
  }

  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-6 px-2" disabled={addLabelMutation.isPending || createAndAddLabelMutation.isPending} data-testid="button-add-label">
              <Plus className="h-3 w-3 mr-1" />
              Add
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-56 p-2 z-[150]" align="start">
            <div className="space-y-1">
              {allLabels.map((label) => (
                <button
                  key={label.id}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover-elevate text-left"
                  onClick={() => {
                    addLabelMutation.mutate({ labelId: label.id, labelName: label.name });
                    setPopoverOpen(false);
                  }}
                  data-testid={`button-select-label-${label.id}`}
                >
                  <div 
                    className="h-3 w-3 rounded-full" 
                    style={{ backgroundColor: label.color }} 
                  />
                  <span className="text-sm truncate">{label.name}</span>
                </button>
              ))}
              <button
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover-elevate text-left text-muted-foreground"
                onClick={() => {
                  setPopoverOpen(false);
                  setShowInlineForm(true);
                }}
                data-testid="button-new-label-inline"
              >
                <Plus className="h-3 w-3" />
                <span className="text-sm">Create new label</span>
              </button>
            </div>
          </PopoverContent>
        </Popover>

      </div>

      {showInlineForm && (
        <div className="mt-3 p-3 border rounded-md bg-muted/30 space-y-3">
          <div className="text-sm font-medium">Create New Label</div>
          <div className="space-y-2">
            <input
              id="new-label-name"
              type="text"
              inputMode="text"
              autoComplete="off"
              enterKeyHint="done"
              autoFocus
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              placeholder="Label name (e.g., Work, Gift)"
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-base shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              data-testid="input-new-label-name"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`h-6 w-6 rounded-md border-2 transition-all ${
                  newLabelColor === c ? "border-foreground scale-110" : "border-transparent"
                }`}
                style={{ backgroundColor: c }}
                onClick={() => setNewLabelColor(c)}
              />
            ))}
          </div>
          <div className="flex items-center gap-2 justify-between">
            <div 
              className="h-6 px-2 rounded text-sm flex items-center"
              style={{ backgroundColor: `${newLabelColor}20`, color: newLabelColor }}
            >
              {newLabelName || "Preview"}
            </div>
            <div className="flex gap-2">
              <Button 
                variant="outline" 
                size="sm"
                onClick={() => {
                  setShowInlineForm(false);
                  setNewLabelName("");
                  setNewLabelColor(PRESET_COLORS[8]);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!newLabelName.trim() || createAndAddLabelMutation.isPending}
                onClick={() => createAndAddLabelMutation.mutate({ name: newLabelName.trim(), color: newLabelColor })}
                data-testid="button-create-new-label"
              >
                Create
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
