import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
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
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/pages/inventory-app/components/ui/form";
import { Loader2, X, Plus, Camera, ImageIcon } from "lucide-react";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { queryClient, apiRequest, inventoryFetch, inventoryUrl } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { useLock } from "@/pages/inventory-app/lib/edit-mode";
import { useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import type { Item, FolderGroup } from "@shared/schema/inventory";

const editItemSchema = z.object({
  name: z.string().min(1, "Item name is required"),
  category: z.enum(["device", "equipment", "consumable", "wire"]),
  quantity: z.number().min(0).optional(),
  lowStockThreshold: z.number().min(0).optional(),
  lowStockLengthFt: z.string().optional(),
  wireLengthFt: z.string().optional(),
  wireNotes: z.string().optional(),
  consumableStatus: z.enum(["filled", "good", "mid", "low", "empty", "ordered"]).optional(),
  sundryTrackingMode: z.enum(["status", "quantity"]).optional(),
  condition: z.enum(["brand_new", "new_opened", "used"]).optional(),
  projectStatus: z.enum(["inventory", "locker", "van", "on_site"]).nullable().optional(),
  cost: z.string().optional(),
  salePrice: z.string().optional(),
  groupName: z.string().optional(),
  variantLabel: z.string().optional(),
});

type EditItemFormData = z.infer<typeof editItemSchema>;

interface EditItemModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: Item | null;
}

export function EditItemModal({ open, onOpenChange, item }: EditItemModalProps) {
  const { toast } = useToast();
  const { isLocked, addPendingAuditLog } = useLock();
  const setEditModalOpen = useEditModalReporter();
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [showCustomGroupInput, setShowCustomGroupInput] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  
  useEffect(() => {
    setEditModalOpen(open);
  }, [open, setEditModalOpen]);

  const { data: folderGroups } = useQuery<FolderGroup[]>({
    queryKey: ["/api/folder-groups", { folderId: item?.folderId }],
    enabled: !!item?.folderId && open,
  });

  const form = useForm<EditItemFormData>({
    resolver: zodResolver(editItemSchema),
    defaultValues: {
      name: "",
      category: "device",
      quantity: 0,
      lowStockThreshold: undefined,
      lowStockLengthFt: "",
      wireLengthFt: "",
      wireNotes: "",
      consumableStatus: "filled",
      sundryTrackingMode: "status",
      condition: undefined,
      projectStatus: null,
      cost: "",
      salePrice: "",
      groupName: "",
      variantLabel: "",
    },
  });

  useEffect(() => {
    if (item && open) {
      form.reset({
        name: item.name,
        category: item.category,
        quantity: item.quantity || 0,
        lowStockThreshold: item.lowStockThreshold ?? undefined,
        lowStockLengthFt: item.lowStockLengthFt ? String(Math.round(parseFloat(item.lowStockLengthFt))) : "",
        wireLengthFt: item.wireLengthFt ? String(Math.round(parseFloat(item.wireLengthFt))) : "",
        wireNotes: item.wireNotes || "",
        consumableStatus: item.consumableStatus || "filled",
        sundryTrackingMode: item.sundryTrackingMode || "status",
        condition: item.condition || undefined,
        projectStatus: item.projectStatus || null,
        cost: item.cost || "",
        salePrice: item.salePrice || "",
        groupName: item.groupName || "",
        variantLabel: item.variantLabel || "",
      });
      setTags(item.tags || []);
      setPhotoPreview(inventoryUrl(item.imageUrl) || null);
      setPhotoFile(null);
      setShowCustomGroupInput(false);
    }
  }, [item, open, form]);

  const category = form.watch("category");

  const updateMutation = useMutation({
    mutationFn: async (data: EditItemFormData) => {
      if (!item) return;
      
      const payload = {
        ...data,
        tags,
        quantity: (data.category === "device" || data.category === "equipment" || (data.category === "consumable" && data.sundryTrackingMode === "quantity")) ? data.quantity : null,
        lowStockThreshold: ((data.category === "device" || data.category === "equipment") || (data.category === "consumable" && data.sundryTrackingMode === "quantity")) && data.lowStockThreshold !== undefined ? data.lowStockThreshold : null,
        lowStockLengthFt: data.category === "wire" && data.lowStockLengthFt ? data.lowStockLengthFt : null,
        wireLengthFt: data.category === "wire" ? data.wireLengthFt : null,
        wireNotes: data.category === "wire" ? data.wireNotes : null,
        consumableStatus: data.category === "consumable" && data.sundryTrackingMode !== "quantity" ? data.consumableStatus : null,
        sundryTrackingMode: data.category === "consumable" ? (data.sundryTrackingMode || "status") : null,
        condition: data.category === "device" ? (data.condition || null) : null,
        projectStatus: data.projectStatus || null,
        cost: data.cost || null,
        salePrice: data.salePrice || null,
        groupName: data.groupName?.trim() || null,
        variantLabel: data.variantLabel?.trim() || null,
        deferAlerts: !isLocked,
        skipAuditLog: !isLocked,
      };
      
      // Track changes for consolidated audit log when in edit mode
      if (!isLocked) {
        addPendingAuditLog({
          itemId: item.id,
          itemName: data.name || item.name,
          folderId: item.folderId,
          beforeState: { ...item },
          afterState: payload,
        });
      }
      
      await apiRequest("PATCH", `/api/items/${item.id}`, payload);
      
      if (photoFile) {
        const formData = new FormData();
        formData.append("image", photoFile);
        await inventoryFetch(`/api/items/${item.id}/image`, {
          method: "POST",
          body: formData,
          credentials: "include",
        });
      }
    },
    onSuccess: () => {
      // Force refetch (not just invalidate) to ensure UI updates in production
      queryClient.refetchQueries({ queryKey: ["/api/items"], type: "active" });
      queryClient.refetchQueries({ queryKey: ["/api/items/search"], type: "active" });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      toast({
        title: "Item updated",
        description: "Changes have been saved successfully.",
      });
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to update item",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handlePhotoSelect = (file: File) => {
    setPhotoFile(file);
    const reader = new FileReader();
    reader.onload = (e) => {
      setPhotoPreview(e.target?.result as string);
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = () => {
    setPhotoFile(null);
    setPhotoPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";
  };

  const handleAddTag = () => {
    const trimmed = tagInput.trim();
    if (trimmed && !tags.includes(trimmed)) {
      setTags([...tags, trimmed]);
      setTagInput("");
    }
  };

  const handleRemoveTag = (tag: string) => {
    setTags(tags.filter((t) => t !== tag));
  };

  const onSubmit = (data: EditItemFormData) => {
    updateMutation.mutate(data);
  };

  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Item</DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="space-y-2">
              <Label>Photo</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handlePhotoSelect(file);
                }}
                data-testid="input-edit-photo-file"
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handlePhotoSelect(file);
                }}
                data-testid="input-edit-photo-camera"
              />
              {photoPreview ? (
                <div className="relative w-full h-32 rounded-md overflow-hidden bg-muted">
                  <img src={photoPreview} alt="Preview" className="w-full h-full object-cover" />
                  <Button
                    type="button"
                    variant="destructive"
                    size="icon"
                    className="absolute top-2 right-2"
                    onClick={handleRemovePhoto}
                    data-testid="button-edit-remove-photo"
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 h-12"
                    onClick={() => cameraInputRef.current?.click()}
                    data-testid="button-edit-take-photo"
                  >
                    <Camera className="w-4 h-4 mr-2" />
                    Take Photo
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 h-12"
                    onClick={() => fileInputRef.current?.click()}
                    data-testid="button-edit-choose-photo"
                  >
                    <ImageIcon className="w-4 h-4 mr-2" />
                    Choose
                  </Button>
                </div>
              )}
            </div>

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Item Name *</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder="Enter item name" className="h-10" data-testid="input-edit-item-name" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="category"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Category *</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="h-10" data-testid="select-edit-category">
                          <SelectValue placeholder="Select category" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="device">Device</SelectItem>
                        <SelectItem value="equipment">Equipment</SelectItem>
                        <SelectItem value="consumable">Sundries</SelectItem>
                        <SelectItem value="wire">Wire</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="groupName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Group</FormLabel>
                    {showCustomGroupInput ? (
                      <div className="flex gap-2">
                        <FormControl>
                          <Input 
                            {...field} 
                            placeholder="Enter group name" 
                            className="h-10" 
                            data-testid="input-edit-custom-group"
                          />
                        </FormControl>
                        <Button 
                          type="button" 
                          variant="outline" 
                          className="h-10"
                          onClick={() => {
                            setShowCustomGroupInput(false);
                            field.onChange("");
                          }}
                          data-testid="button-edit-cancel-custom-group"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    ) : (
                      <Select 
                        onValueChange={(val) => {
                          if (val === "__new__") {
                            setShowCustomGroupInput(true);
                            field.onChange("");
                          } else {
                            field.onChange(val === "__none__" ? "" : val);
                          }
                        }} 
                        value={field.value || "__none__"}
                      >
                        <FormControl>
                          <SelectTrigger className="h-10" data-testid="select-edit-group">
                            <SelectValue placeholder="No group" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="__none__">No group</SelectItem>
                          {folderGroups?.map((group) => (
                            <SelectItem key={group.id} value={group.name}>
                              {group.name}
                            </SelectItem>
                          ))}
                          <SelectItem value="__new__">+ Add new group</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* Quantity & Low Stock Threshold row */}
            {(category === "device" || category === "equipment") && (
              <div className="grid grid-cols-2 gap-3">
                <FormField
                  control={form.control}
                  name="quantity"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Quantity</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          onChange={(e) => field.onChange(parseInt(e.target.value, 10) || 0)}
                          className="h-10"
                          data-testid="input-edit-quantity"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="lowStockThreshold"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Low Stock Alert</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          placeholder="Optional"
                          value={field.value ?? ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            field.onChange(val === "" ? undefined : parseInt(val, 10) || 0);
                          }}
                          className="h-10"
                          data-testid="input-edit-low-stock-threshold"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            )}

            {/* Condition row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {category === "device" && (
                <FormField
                  control={form.control}
                  name="condition"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Condition</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || ""}>
                        <FormControl>
                          <SelectTrigger className="h-10" data-testid="select-edit-condition">
                            <SelectValue placeholder="Select condition" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="brand_new">Brand New (Unopened)</SelectItem>
                          <SelectItem value="new_opened">New (Opened)</SelectItem>
                          <SelectItem value="used">Used</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              {category === "wire" && (
                <FormField
                  control={form.control}
                  name="wireLengthFt"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Length (feet)</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          step="1"
                          className="h-10"
                          data-testid="input-edit-wire-length"
                          onChange={(e) => {
                            const val = e.target.value;
                            const rounded = val ? String(Math.round(parseFloat(val))) : "";
                            field.onChange(rounded === "NaN" ? "" : rounded);
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>

            {category === "wire" && (
              <FormField
                control={form.control}
                name="lowStockLengthFt"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Low Stock Alert (feet)</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step="1"
                        placeholder="Optional"
                        className="h-10"
                        data-testid="input-edit-wire-low-stock-length"
                        onChange={(e) => {
                          const val = e.target.value;
                          const rounded = val ? String(Math.round(parseFloat(val))) : "";
                          field.onChange(rounded === "NaN" ? "" : rounded);
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {category === "consumable" && (
              <div className="space-y-3">
                <FormField
                  control={form.control}
                  name="sundryTrackingMode"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tracking Mode</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || "status"}>
                        <FormControl>
                          <SelectTrigger className="h-10" data-testid="select-edit-tracking-mode">
                            <SelectValue placeholder="Select tracking mode" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="status">Status-Based (Filled / Good / Mid / Low / Empty)</SelectItem>
                          <SelectItem value="quantity">Quantity-Based (numeric count)</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {(!form.watch("sundryTrackingMode") || form.watch("sundryTrackingMode") === "status") && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="consumableStatus"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Status</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger className="h-10" data-testid="select-edit-status">
                                <SelectValue placeholder="Select status" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="ordered">Ordered</SelectItem>
                              <SelectItem value="filled">Filled</SelectItem>
                              <SelectItem value="good">Good</SelectItem>
                              <SelectItem value="mid">Mid</SelectItem>
                              <SelectItem value="low">Low</SelectItem>
                              <SelectItem value="empty">Empty</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                )}
                {form.watch("sundryTrackingMode") === "quantity" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      control={form.control}
                      name="quantity"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Quantity</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              className="h-10"
                              data-testid="input-edit-sundry-quantity"
                              {...field}
                              value={field.value ?? ""}
                              onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : 0)}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="lowStockThreshold"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Low Stock Threshold</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              className="h-10"
                              data-testid="input-edit-sundry-threshold"
                              {...field}
                              value={field.value ?? ""}
                              onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : 0)}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                )}
              </div>
            )}

            <FormField
              control={form.control}
              name="projectStatus"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Project Status</FormLabel>
                  <Select
                    onValueChange={(val) => field.onChange(val === "none" ? null : val)}
                    value={field.value || "none"}
                  >
                    <FormControl>
                      <SelectTrigger className="h-10" data-testid="select-edit-project-status">
                        <SelectValue placeholder="No project status" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      <SelectItem value="inventory">Inventory</SelectItem>
                      <SelectItem value="locker">Locker</SelectItem>
                      <SelectItem value="van">Van</SelectItem>
                      <SelectItem value="on_site">On-Site</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Tags</Label>
                <div className="flex gap-2">
                  <Input
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    placeholder="Add tag"
                    className="h-10 flex-1"
                    data-testid="input-edit-tag"
                  />
                  <Button type="button" variant="outline" onClick={handleAddTag} className="h-12" data-testid="button-edit-add-tag">
                    <Plus className="w-4 h-4" />
                  </Button>
                </div>
                {tags.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {tags.map((tag) => (
                      <Badge key={tag} variant="secondary" className="gap-1">
                        {tag}
                        <button type="button" onClick={() => handleRemoveTag(tag)} className="ml-1">
                          <X className="w-3 h-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="cost"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Cost</FormLabel>
                    <FormControl>
                      <Input {...field} type="number" inputMode="decimal" step="0.01" placeholder="0.00" className="h-10" data-testid="input-edit-cost" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="salePrice"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Sale Price</FormLabel>
                    <FormControl>
                      <Input {...field} type="number" inputMode="decimal" step="0.01" placeholder="0.00" className="h-10" data-testid="input-edit-sale-price" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-edit-cancel">
                Cancel
              </Button>
              <Button type="submit" disabled={updateMutation.isPending} data-testid="button-edit-save">
                {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                Save Changes
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
