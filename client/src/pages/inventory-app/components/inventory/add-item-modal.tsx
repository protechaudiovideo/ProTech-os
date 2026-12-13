import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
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
import { Loader2, X, Plus, Camera, ImageIcon, MapPin, Folder, Layers, ChevronRight, ChevronDown, ChevronUp } from "lucide-react";
import { Switch } from "@/pages/inventory-app/components/ui/switch";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { queryClient, apiRequest, inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import { useState, useRef, useMemo, useEffect } from "react";
import { useEditModalReporter } from "@/pages/inventory-app/lib/edit-modal-context";
import { useAddItem, type AddItemInitialValues } from "@/pages/inventory-app/lib/add-item-context";
import type { ItemCategory, ConsumableStatus, ItemCondition, FolderGroup, Location, Folder as FolderType } from "@shared/schema/inventory";

const capitalizeItemWords = (value: string) =>
  value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

const addItemSchema = z.object({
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
  cost: z.string().optional(),
  salePrice: z.string().optional(),
  groupName: z.string().optional(),
  variantLabel: z.string().optional(),
});

type AddItemFormData = z.infer<typeof addItemSchema>;

function buildFolderPath(folder: FolderType, allFolders: FolderType[]): string {
  const path: string[] = [folder.name];
  let current = folder;
  
  while (current.parentFolderId) {
    const parent = allFolders.find(f => f.id === current.parentFolderId);
    if (parent) {
      path.unshift(parent.name);
      current = parent;
    } else {
      break;
    }
  }
  
  return path.join(" / ");
}

interface AddItemModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folderId?: string;
}

export function AddItemModal({ open, onOpenChange, folderId }: AddItemModalProps) {
  const { toast } = useToast();
  const setEditModalOpen = useEditModalReporter();
  const { initialValues, closeAddItem } = useAddItem();
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [showCustomGroupInput, setShowCustomGroupInput] = useState(false);
  const [showCost, setShowCost] = useState(false);
  const [showSalePrice, setShowSalePrice] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [showLowStock, setShowLowStock] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const [pathPickerExpanded, setPathPickerExpanded] = useState(false);
  const [optionalFieldsOpen, setOptionalFieldsOpen] = useState(false);
  const [quantityDraft, setQuantityDraft] = useState("1");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  
  const showLocationPicker = !folderId;
  const [selectedLocationId, setSelectedLocationId] = useState<string>("");
  const [selectedFolderId, setSelectedFolderId] = useState<string>("");
  const [selectedGroupId, setSelectedGroupId] = useState<string>("none");
  
  const effectiveFolderId = folderId || selectedFolderId;
  const [showPickerCustomGroup, setShowPickerCustomGroup] = useState(false);
  const [pickerCustomGroupName, setPickerCustomGroupName] = useState("");
  
  useEffect(() => {
    setEditModalOpen(open);
    return () => setEditModalOpen(false);
  }, [open, setEditModalOpen]);
  
  useEffect(() => {
    if (!open) {
      setSelectedLocationId("");
      setSelectedFolderId("");
      setSelectedGroupId("none");
      setShowPickerCustomGroup(false);
      setPickerCustomGroupName("");
      setShowCost(false);
      setShowSalePrice(false);
      setShowTags(false);
      setShowLowStock(false);
      setShowPhoto(false);
      setPhotoFile(null);
      setPhotoPreview(null);
      setPathPickerExpanded(false);
      setOptionalFieldsOpen(false);
      setQuantityDraft("1");
      closeAddItem();
    }
  }, [open, closeAddItem]);

  const { data: locations, isLoading: locationsLoading } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
    enabled: open && showLocationPicker,
  });

  const { data: allFolders, isLoading: foldersLoading } = useQuery<FolderType[]>({
    queryKey: ["/api/folders/all"],
    enabled: open && showLocationPicker,
  });

  const folders = useMemo(() => {
    if (!allFolders || !selectedLocationId) return [];
    return allFolders.filter(f => f.locationId === selectedLocationId);
  }, [allFolders, selectedLocationId]);

  // Default the pickers to Warehouse > Inventory when the modal opens
  // (user can still change them)
  const defaultsAppliedRef = useRef(false);
  const groupDefaultPendingRef = useRef(false);
  useEffect(() => {
    if (!open) {
      defaultsAppliedRef.current = false;
      return;
    }
    if (defaultsAppliedRef.current || !showLocationPicker) return;
    if (!locations || !allFolders) return;
    defaultsAppliedRef.current = true;
    if (selectedLocationId || selectedFolderId) return;
    const warehouse = locations.find(l => l.name.toLowerCase() === "warehouse");
    if (!warehouse) return;
    setSelectedLocationId(warehouse.id);
    const inventoryFolder = allFolders.find(
      f => f.locationId === warehouse.id && f.name.toLowerCase() === "inventory"
    );
    if (inventoryFolder) {
      setSelectedFolderId(inventoryFolder.id);
      groupDefaultPendingRef.current = true;
    }
  }, [open, showLocationPicker, locations, allFolders, selectedLocationId, selectedFolderId]);

  const foldersWithPaths = useMemo(() => {
    if (!allFolders) return [];
    return folders.map(folder => ({
      ...folder,
      displayPath: buildFolderPath(folder, allFolders),
    })).sort((a, b) => a.displayPath.localeCompare(b.displayPath));
  }, [folders, allFolders]);

  const { data: pickerFolderGroups, isLoading: pickerGroupsLoading } = useQuery<FolderGroup[]>({
    queryKey: ["/api/folder-groups", { folderId: selectedFolderId }],
    enabled: open && showLocationPicker && !!selectedFolderId,
  });

  // After defaulting to Warehouse > Inventory, also default the group to "Devices"
  useEffect(() => {
    if (!open) {
      groupDefaultPendingRef.current = false;
      return;
    }
    if (!groupDefaultPendingRef.current || !pickerFolderGroups) return;
    groupDefaultPendingRef.current = false;
    if (selectedGroupId !== "none") return;
    const devicesGroup = pickerFolderGroups.find(
      g => g.name.toLowerCase() === "devices" || g.name.toLowerCase() === "device"
    );
    if (devicesGroup) {
      setSelectedGroupId(devicesGroup.id);
    }
  }, [open, pickerFolderGroups, selectedGroupId]);

  const handleLocationChange = (locationId: string) => {
    setSelectedLocationId(locationId);
    setSelectedFolderId("");
    setSelectedGroupId("none");
  };

  const handleFolderChange = (newFolderId: string) => {
    setSelectedFolderId(newFolderId);
    setSelectedGroupId("none");
    setShowPickerCustomGroup(false);
    setPickerCustomGroupName("");
  };

  const { data: folderGroups } = useQuery<FolderGroup[]>({
    queryKey: ["/api/folder-groups", { folderId: effectiveFolderId }],
    enabled: !!effectiveFolderId && open,
  });

  const form = useForm<AddItemFormData>({
    resolver: zodResolver(addItemSchema),
    defaultValues: {
      name: "",
      category: "device",
      quantity: 1,
      lowStockThreshold: undefined,
      lowStockLengthFt: "",
      wireLengthFt: "",
      wireNotes: "",
      consumableStatus: "filled",
      condition: "brand_new",
      cost: "",
      salePrice: "",
      groupName: "",
      variantLabel: "",
    },
  });

  useEffect(() => {
    if (open && initialValues) {
      if (initialValues.name) {
        form.setValue("name", initialValues.name);
      }
      if (initialValues.category) {
        form.setValue("category", initialValues.category);
      }
      if (initialValues.quantity !== undefined) {
        form.setValue("quantity", initialValues.quantity);
        setQuantityDraft(String(initialValues.quantity));
      }
      if (initialValues.locationId) {
        setSelectedLocationId(initialValues.locationId);
      }
      if (initialValues.folderId) {
        setSelectedFolderId(initialValues.folderId);
      }
    }
  }, [open, initialValues, form]);

  const category = form.watch("category");

  const createMutation = useMutation({
    mutationFn: async (data: AddItemFormData) => {
      const targetFolderId = effectiveFolderId;
      
      // Determine the group name based on context
      let finalGroupName: string | null = null;
      if (showLocationPicker) {
        // Location picker flow: check for custom group name first, then selected existing group
        if (showPickerCustomGroup && pickerCustomGroupName.trim()) {
          finalGroupName = pickerCustomGroupName.trim();
        } else if (selectedGroupId !== "none") {
          const pickerGroup = pickerFolderGroups?.find(g => g.id === selectedGroupId);
          finalGroupName = pickerGroup?.name || null;
        }
      } else {
        // Direct folder context: use form's groupName field
        finalGroupName = data.groupName?.trim() || null;
      }
      
      const payload = {
        ...data,
        name: capitalizeItemWords(data.name.trim()),
        folderId: targetFolderId,
        tags: showTags ? tags : [],
        quantity: ((data.category === "device" || data.category === "equipment") || (data.category === "consumable" && data.sundryTrackingMode === "quantity")) && data.quantity !== undefined ? data.quantity : null,
        lowStockThreshold: showLowStock && ((data.category === "device" || data.category === "equipment") || (data.category === "consumable" && data.sundryTrackingMode === "quantity")) && data.lowStockThreshold !== undefined ? data.lowStockThreshold : null,
        lowStockLengthFt: showLowStock && data.category === "wire" && data.lowStockLengthFt ? data.lowStockLengthFt : null,
        wireLengthFt: data.category === "wire" && data.wireLengthFt ? data.wireLengthFt : null,
        wireNotes: data.category === "wire" && data.wireNotes ? data.wireNotes : null,
        consumableStatus: data.category === "consumable" && data.sundryTrackingMode !== "quantity" ? data.consumableStatus : null,
        sundryTrackingMode: data.category === "consumable" ? (data.sundryTrackingMode || "status") : null,
        condition: data.category === "device" ? (data.condition || null) : null,
        projectStatus: null,
        cost: showCost && data.cost ? data.cost : null,
        salePrice: showSalePrice && data.salePrice ? data.salePrice : null,
        groupName: finalGroupName,
        variantLabel: data.variantLabel?.trim() || null,
      };
      const response = await apiRequest("POST", "/api/items", payload);
      const item = await response.json();
      
      if (showPhoto && photoFile && item.id) {
        const formData = new FormData();
        formData.append("image", photoFile);
        await inventoryFetch(`/api/items/${item.id}/image`, {
          method: "POST",
          body: formData,
          credentials: "include",
        });
      }
      
      return item;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/items/search"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folder-groups"] });
      form.reset();
      setTags([]);
      setPhotoFile(null);
      setPhotoPreview(null);
      setShowCustomGroupInput(false);
      setShowPickerCustomGroup(false);
      setPickerCustomGroupName("");
      onOpenChange(false);
    },
    onError: (error) => {
      toast({
        title: "Failed to create item",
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

  const onSubmit = (data: AddItemFormData) => {
    if (showLocationPicker && !selectedFolderId) {
      toast({
        title: "Select a folder",
        description: "Please select a location and folder for the item",
        variant: "destructive",
      });
      return;
    }
    
    // Validate custom group name if "Add new group" was selected
    if (showLocationPicker && showPickerCustomGroup && !pickerCustomGroupName.trim()) {
      toast({
        title: "Enter group name",
        description: "Please enter a name for the new group or cancel to skip",
        variant: "destructive",
      });
      return;
    }
    
    createMutation.mutate(data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add New Item</DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {/* Location Picker - shown when no folderId is provided */}
            {showLocationPicker && (
              <div className="pb-3 border-b space-y-3">
                {/* Compact breadcrumb path, like a file explorer */}
                <button
                  type="button"
                  onClick={() => setPathPickerExpanded((v) => !v)}
                  className="w-full flex items-center gap-1 text-xs text-muted-foreground bg-muted/50 rounded-md px-2 py-1.5 min-w-0"
                  data-testid="button-path-breadcrumb"
                >
                  <MapPin className="w-3 h-3 shrink-0" />
                  <span className="flex items-center gap-1 truncate min-w-0">
                    {(() => {
                      const locName = locations?.find((l) => l.id === selectedLocationId)?.name;
                      const folderName = foldersWithPaths.find((f) => f.id === selectedFolderId)?.displayPath;
                      const groupName = showPickerCustomGroup
                        ? pickerCustomGroupName || "New group"
                        : pickerFolderGroups?.find((g) => g.id === selectedGroupId)?.name;
                      const parts = [locName, folderName, groupName].filter(Boolean) as string[];
                      if (parts.length === 0) return <span className="italic">Choose location…</span>;
                      return parts.map((part, i) => (
                        <span key={i} className="flex items-center gap-1 min-w-0">
                          {i > 0 && <ChevronRight className="w-3 h-3 shrink-0" />}
                          <span className="truncate">{part}</span>
                        </span>
                      ));
                    })()}
                  </span>
                  <span className="ml-auto shrink-0 text-primary font-medium">
                    {pathPickerExpanded ? "Done" : "Change"}
                  </span>
                </button>

                {pathPickerExpanded && (
                <div className="space-y-4">
                <div className="space-y-2">
                  <Label className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-muted-foreground" />
                    Location
                  </Label>
                  <Select
                    value={selectedLocationId}
                    onValueChange={handleLocationChange}
                    disabled={locationsLoading}
                  >
                    <SelectTrigger data-testid="select-add-location">
                      <SelectValue placeholder={locationsLoading ? "Loading locations..." : "Select a location..."} />
                    </SelectTrigger>
                    <SelectContent>
                      {locations?.map((loc) => (
                        <SelectItem key={loc.id} value={loc.id} data-testid={`select-location-${loc.id}`}>
                          {loc.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {selectedLocationId && (
                  <div className="space-y-2">
                    <Label className="flex items-center gap-2">
                      <Folder className="w-4 h-4 text-muted-foreground" />
                      Folder
                    </Label>
                    <Select
                      value={selectedFolderId}
                      onValueChange={handleFolderChange}
                      disabled={foldersLoading}
                    >
                      <SelectTrigger data-testid="select-add-folder">
                        <SelectValue placeholder={foldersLoading ? "Loading folders..." : "Select a folder..."} />
                      </SelectTrigger>
                      <SelectContent>
                        {foldersWithPaths.length === 0 ? (
                          <div className="px-2 py-1.5 text-sm text-muted-foreground">
                            No folders in this location
                          </div>
                        ) : (
                          foldersWithPaths.map((folder) => (
                            <SelectItem key={folder.id} value={folder.id} data-testid={`select-folder-${folder.id}`}>
                              {folder.displayPath}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {selectedFolderId && (
                  <div className="space-y-2">
                    <Label className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-muted-foreground" />
                      Group (Optional)
                    </Label>
                    {showPickerCustomGroup ? (
                      <div className="flex gap-2">
                        <Input
                          value={pickerCustomGroupName}
                          onChange={(e) => setPickerCustomGroupName(e.target.value)}
                          placeholder="Enter new group name"
                          className="h-10"
                          data-testid="input-picker-custom-group"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          className="h-10"
                          onClick={() => {
                            setShowPickerCustomGroup(false);
                            setPickerCustomGroupName("");
                          }}
                          data-testid="button-cancel-picker-custom-group"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    ) : (
                      <Select
                        value={selectedGroupId}
                        onValueChange={(val) => {
                          if (val === "__new__") {
                            setShowPickerCustomGroup(true);
                            setSelectedGroupId("none");
                          } else {
                            setSelectedGroupId(val);
                          }
                        }}
                        disabled={pickerGroupsLoading}
                      >
                        <SelectTrigger data-testid="select-add-group">
                          <SelectValue placeholder={pickerGroupsLoading ? "Loading groups..." : "No group"} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none" data-testid="select-group-none">
                            No group
                          </SelectItem>
                          {pickerFolderGroups?.map((group) => (
                            <SelectItem key={group.id} value={group.id} data-testid={`select-group-${group.id}`}>
                              {group.name}
                            </SelectItem>
                          ))}
                          <SelectItem value="__new__" data-testid="select-group-new">
                            <span className="flex items-center gap-1">
                              <Plus className="w-4 h-4" />
                              Add new group
                            </span>
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                )}
                </div>
                )}
              </div>
            )}

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Item Name *</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      onBlur={() => {
                        field.onChange(capitalizeItemWords(field.value));
                        field.onBlur();
                      }}
                      placeholder="Enter item name"
                      className="h-10"
                      data-testid="input-item-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Category & Quantity/Group row */}
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="category"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Category *</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger className="h-10" data-testid="select-category">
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

              {(category === "device" || category === "equipment") && (
                <FormField
                  control={form.control}
                  name="quantity"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Quantity</FormLabel>
                      <FormControl>
                        <Input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          value={quantityDraft}
                          onChange={(e) => {
                            const val = e.target.value.replace(/\D/g, "");
                            setQuantityDraft(val);
                            field.onChange(val === "" ? undefined : parseInt(val, 10));
                          }}
                          className="h-10"
                          data-testid="input-quantity"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {!showLocationPicker && (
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
                              data-testid="input-custom-group"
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
                            data-testid="button-cancel-custom-group"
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
                            <SelectTrigger className="h-10" data-testid="select-group">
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
              )}
            </div>

            {/* Low Stock Threshold row */}
            {(category === "device" || category === "equipment") && showLowStock && (
              <div className="grid grid-cols-2 gap-3">
                {showLowStock && (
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
                            data-testid="input-low-stock-threshold"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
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
                          <SelectTrigger className="h-10" data-testid="select-condition">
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
                          data-testid="input-wire-length"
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

            {category === "wire" && showLowStock && (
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
                        data-testid="input-wire-low-stock-length"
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
                          <SelectTrigger className="h-10" data-testid="select-tracking-mode">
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
                          <Select onValueChange={field.onChange} defaultValue={field.value}>
                            <FormControl>
                              <SelectTrigger className="h-10" data-testid="select-status">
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
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              className="h-10"
                              data-testid="input-sundry-quantity"
                              {...field}
                              value={quantityDraft}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "");
                                setQuantityDraft(val);
                                field.onChange(val === "" ? undefined : parseInt(val, 10));
                              }}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {showLowStock && (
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
                                data-testid="input-sundry-threshold"
                                {...field}
                                value={field.value ?? ""}
                                onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : 0)}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Optional Fields Toggles */}
            <div className="space-y-3 border rounded-lg p-3" data-testid="optional-fields-section">
              <button
                type="button"
                onClick={() => setOptionalFieldsOpen((v) => !v)}
                className="w-full flex items-center justify-between"
                data-testid="button-toggle-optional-fields"
              >
                <p className="text-sm font-medium text-muted-foreground">Optional Fields</p>
                {optionalFieldsOpen ? (
                  <ChevronUp className="w-4 h-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-muted-foreground" />
                )}
              </button>

              {optionalFieldsOpen && (
              <>
              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-low-stock" className="text-sm cursor-pointer">Low Stock Alerts</Label>
                <Switch id="toggle-low-stock" checked={showLowStock} onCheckedChange={setShowLowStock} data-testid="toggle-low-stock" />
              </div>
              
              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-tags" className="text-sm cursor-pointer">Tags</Label>
                <Switch id="toggle-tags" checked={showTags} onCheckedChange={setShowTags} data-testid="toggle-tags" />
              </div>
              {showTags && (
                <div className="space-y-2 pl-1">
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
                      data-testid="input-tag"
                    />
                    <Button type="button" variant="outline" onClick={handleAddTag} className="h-12" data-testid="button-add-tag">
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
              )}

              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-cost" className="text-sm cursor-pointer">Cost</Label>
                <Switch id="toggle-cost" checked={showCost} onCheckedChange={setShowCost} data-testid="toggle-cost" />
              </div>
              {showCost && (
                <div className="pl-1">
                  <FormField
                    control={form.control}
                    name="cost"
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <Input {...field} type="number" inputMode="decimal" step="0.01" placeholder="0.00" className="h-10" data-testid="input-cost" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}

              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-sale-price" className="text-sm cursor-pointer">Sale Price</Label>
                <Switch id="toggle-sale-price" checked={showSalePrice} onCheckedChange={setShowSalePrice} data-testid="toggle-sale-price" />
              </div>
              {showSalePrice && (
                <div className="pl-1">
                  <FormField
                    control={form.control}
                    name="salePrice"
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <Input {...field} type="number" inputMode="decimal" step="0.01" placeholder="0.00" className="h-10" data-testid="input-sale-price" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}

              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-photo" className="text-sm cursor-pointer">Photo</Label>
                <Switch id="toggle-photo" checked={showPhoto} onCheckedChange={setShowPhoto} data-testid="toggle-photo" />
              </div>
              {showPhoto && (
                <div className="space-y-2 pl-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/gif,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handlePhotoSelect(file);
                    }}
                    data-testid="input-photo-file"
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
                    data-testid="input-photo-camera"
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
                        data-testid="button-remove-photo"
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
                        data-testid="button-take-photo"
                      >
                        <Camera className="w-4 h-4 mr-2" />
                        Take Photo
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="flex-1 h-12"
                        onClick={() => fileInputRef.current?.click()}
                        data-testid="button-choose-photo"
                      >
                        <ImageIcon className="w-4 h-4 mr-2" />
                        Choose
                      </Button>
                    </div>
                  )}
                </div>
              )}
              </>
              )}
            </div>

            {/* Actions */}
            <div className="flex justify-end gap-3 pt-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel">
                Cancel
              </Button>
              <Button 
                type="submit" 
                disabled={createMutation.isPending || (showLocationPicker && !effectiveFolderId)} 
                data-testid="button-save-item"
              >
                {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                Add Item
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
