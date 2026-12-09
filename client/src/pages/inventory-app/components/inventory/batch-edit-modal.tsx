import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/pages/inventory-app/components/ui/dialog";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Label } from "@/pages/inventory-app/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/inventory-app/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/pages/inventory-app/components/ui/radio-group";
import { Loader2, Package, Minus, Plus } from "lucide-react";
import { queryClient, apiRequest } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { useLock } from "@/pages/inventory-app/lib/edit-mode";
import type { Item, ConsumableStatus } from "@shared/schema/inventory";

interface BatchEditModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedItems: Item[];
  onComplete: () => void;
}

type UpdateMode = "none" | "set" | "delta";

export function BatchEditModal({ open, onOpenChange, selectedItems, onComplete }: BatchEditModalProps) {
  const { toast } = useToast();
  const { resetTimer } = useLock();
  const [quantityMode, setQuantityMode] = useState<UpdateMode>("none");
  const [quantityValue, setQuantityValue] = useState(0);
  const [statusMode, setStatusMode] = useState<"none" | "set">("none");
  const [statusValue, setStatusValue] = useState<ConsumableStatus>("filled");

  const hasDeviceOrEquipment = selectedItems.some(
    (item) => item.category === "device" || item.category === "equipment"
  );
  const hasConsumables = selectedItems.some((item) => item.category === "consumable");

  const batchUpdateMutation = useMutation({
    mutationFn: async (data: { itemIds: string[]; updates: Record<string, unknown> }) => {
      const response = await apiRequest("POST", "/api/items/batch", data);
      return response.json();
    },
    onSuccess: () => {
      const folderId = selectedItems[0]?.folderId;
      if (folderId) {
        queryClient.invalidateQueries({ queryKey: ["/api/items", { folderId }] });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      resetTimer();
      onComplete();
      onOpenChange(false);
      resetForm();
    },
    onError: (error: Error) => {
      toast({
        title: "Batch update failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const resetForm = () => {
    setQuantityMode("none");
    setQuantityValue(0);
    setStatusMode("none");
    setStatusValue("filled");
  };

  const handleSubmit = () => {
    const updates: Record<string, unknown> = {};

    if (quantityMode === "set") {
      updates.quantity = quantityValue;
    } else if (quantityMode === "delta") {
      updates.quantityDelta = quantityValue;
    }

    if (statusMode === "set") {
      updates.consumableStatus = statusValue;
    }

    if (Object.keys(updates).length === 0) {
      toast({
        title: "No changes selected",
        description: "Please select at least one update to apply",
        variant: "destructive",
      });
      return;
    }

    batchUpdateMutation.mutate({
      itemIds: selectedItems.map((item) => item.id),
      updates,
    });
  };

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) {
      resetForm();
    }
    onOpenChange(newOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Batch Edit Items</DialogTitle>
          <DialogDescription>
            Update {selectedItems.length} selected item{selectedItems.length !== 1 ? "s" : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {hasDeviceOrEquipment && (
            <div className="space-y-3">
              <Label className="text-sm font-medium">Quantity Update</Label>
              <RadioGroup
                value={quantityMode}
                onValueChange={(v) => setQuantityMode(v as UpdateMode)}
                className="flex flex-col gap-2"
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="none" id="qty-none" data-testid="radio-qty-none" />
                  <Label htmlFor="qty-none" className="font-normal">No change</Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="set" id="qty-set" data-testid="radio-qty-set" />
                  <Label htmlFor="qty-set" className="font-normal">Set to specific value</Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="delta" id="qty-delta" data-testid="radio-qty-delta" />
                  <Label htmlFor="qty-delta" className="font-normal">Add/subtract amount</Label>
                </div>
              </RadioGroup>

              {quantityMode !== "none" && (
                <div className="flex items-center gap-2 mt-2 pl-6">
                  {quantityMode === "delta" && (
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setQuantityValue((v) => v - 1)}
                      data-testid="button-qty-decrease"
                    >
                      <Minus className="w-4 h-4" />
                    </Button>
                  )}
                  <Input
                    type="number"
                    value={quantityValue}
                    onChange={(e) => setQuantityValue(parseInt(e.target.value) || 0)}
                    className="w-24 text-center"
                    min={quantityMode === "set" ? 0 : undefined}
                    data-testid="input-qty-value"
                  />
                  {quantityMode === "delta" && (
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setQuantityValue((v) => v + 1)}
                      data-testid="button-qty-increase"
                    >
                      <Plus className="w-4 h-4" />
                    </Button>
                  )}
                  {quantityMode === "delta" && (
                    <span className="text-sm text-muted-foreground">
                      {quantityValue > 0 ? `+${quantityValue}` : quantityValue}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {hasConsumables && (
            <div className="space-y-3">
              <Label className="text-sm font-medium">Status Update</Label>
              <RadioGroup
                value={statusMode}
                onValueChange={(v) => setStatusMode(v as "none" | "set")}
                className="flex flex-col gap-2"
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="none" id="status-none" data-testid="radio-status-none" />
                  <Label htmlFor="status-none" className="font-normal">No change</Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="set" id="status-set" data-testid="radio-status-set" />
                  <Label htmlFor="status-set" className="font-normal">Set status to</Label>
                </div>
              </RadioGroup>

              {statusMode === "set" && (
                <div className="pl-6">
                  <Select value={statusValue} onValueChange={(v) => setStatusValue(v as ConsumableStatus)}>
                    <SelectTrigger className="w-40" data-testid="select-status-value">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ordered">Ordered</SelectItem>
                      <SelectItem value="filled">Filled</SelectItem>
                      <SelectItem value="good">Good</SelectItem>
                      <SelectItem value="mid">Mid</SelectItem>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="empty">Empty</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          {!hasDeviceOrEquipment && !hasConsumables && (
            <div className="text-center py-4 text-muted-foreground">
              <Package className="w-8 h-8 mx-auto mb-2" />
              <p className="text-sm">Selected items don't support batch editing</p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            data-testid="button-batch-cancel"
          >
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={batchUpdateMutation.isPending || (!hasDeviceOrEquipment && !hasConsumables)}
            data-testid="button-batch-apply"
          >
            {batchUpdateMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : null}
            Apply to {selectedItems.length} item{selectedItems.length !== 1 ? "s" : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
