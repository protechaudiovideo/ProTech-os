import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useEffect, useState, useRef } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/pages/projects-app/components/ui/sheet";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/pages/projects-app/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/projects-app/components/ui/select";
import { Input } from "@/pages/projects-app/components/ui/input";
import { Textarea } from "@/pages/projects-app/components/ui/textarea";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Skeleton } from "@/pages/projects-app/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/pages/projects-app/components/ui/tabs";
import { ScrollArea } from "@/pages/projects-app/components/ui/scroll-area";
import { Separator } from "@/pages/projects-app/components/ui/separator";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import { Checkbox } from "@/pages/projects-app/components/ui/checkbox";
import { Loader2, Save, Clock, MessageSquare, Plus, ExternalLink, FileText, BookOpen, Trash2, Upload, Unlink, X, Link2 } from "lucide-react";
import type { Item, ItemActivityLog, ItemComment, DropdownOption, ItemManualWithDetails, ProductManual } from "@shared/schema/projects";
import { apiRequest, queryClient, projectsFetch, projectsUrl } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";
import { LocationCombobox } from "@/pages/projects-app/components/location-combobox";
import { ComboboxWithAdd } from "@/pages/projects-app/components/combobox-with-add";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";

const itemFormSchema = z.object({
  location: z.string().optional(),
  system: z.string().optional(),
  itemType: z.string().optional(),
  itemName: z.string().optional(),
  itemDescription: z.string().optional(),
  brand: z.string().optional(),
  qtyRequired: z.coerce.number().min(0).optional(),
  qtyOrdered: z.coerce.number().min(0).optional(),
  qtyFromLocker: z.coerce.number().min(0).optional(),
  costPerUnit: z.string().optional(),
  discount: z.string().optional(),
  pickupLocation1: z.string().optional(),
  pickupLocation2: z.string().optional(),
  lastUpdatedStatus1: z.string().optional(),
  lastUpdatedStatus2: z.string().optional(),
  inBinReady: z.string().optional(),
  binLabel: z.string().optional(),
  installLocation: z.string().optional(),
  installed: z.string().optional(),
  serialMacIp: z.string().optional(),
  warrantyReturnWindow: z.string().optional(),
  invoicePoNumber: z.string().optional(),
  comments: z.string().optional(),
  backend: z.string().optional(),
  category: z.string().optional(),
  whoSuppliesItem: z.string().optional(),
  vendor: z.string().optional(),
  orderDate: z.string().optional(),
  estimatedArrivalDate: z.string().optional(),
  actualArrivalDate: z.string().optional(),
  modelPartSku: z.string().optional(),
  testedProvisioned: z.string().optional(),
});

type ItemFormValues = z.infer<typeof itemFormSchema>;

const handleKeyboardDismiss = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    const target = e.target as HTMLInputElement | HTMLTextAreaElement;
    target.blur();
  }
};

interface ItemDrawerProps {
  itemId: string | null;
  projectId: string;
  packageTrackingNumber?: string;
  onClose: () => void;
  mode?: "edit" | "create";
  defaultSystem?: string;
  readOnly?: boolean;
}

export function ItemDrawer({ itemId, projectId, packageTrackingNumber, onClose, mode = "edit", defaultSystem, readOnly = false }: ItemDrawerProps) {
  const { toast } = useToast();
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const externalAppLinksEnabled = Boolean(features?.external_app_links && features?.package_tracker_app);
  const manualsEnabled = Boolean(features?.manuals);
  const manualUploadsEnabled = Boolean(features?.manual_uploads);
  const manualMatchingEnabled = Boolean(features?.manual_matching);
  const manualItemActionsEnabled = manualUploadsEnabled && manualMatchingEnabled;
  const isCreateMode = mode === "create";
  const [newComment, setNewComment] = useState("");

  const { data: item, isLoading: itemLoading } = useQuery<Item>({
    queryKey: ["/api/items", itemId],
    queryFn: async () => {
      const response = await apiRequest("GET", `/api/items/${itemId}?refreshInventoryNote=1`);
      return response.json();
    },
    refetchOnMount: "always",
    staleTime: 0,
    enabled: !!itemId && !isCreateMode,
  });

  const { data: activityLog } = useQuery<ItemActivityLog[]>({
    queryKey: ["/api/items", itemId, "activity"],
    enabled: !!itemId && !isCreateMode,
  });

  const { data: comments } = useQuery<ItemComment[]>({
    queryKey: ["/api/items", itemId, "comments"],
    enabled: !!itemId && !isCreateMode,
  });

  const { data: dropdownOptions } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  const { data: itemManuals = [] } = useQuery<ItemManualWithDetails[]>({
    queryKey: ["/api/items", itemId, "manuals"],
    enabled: !!itemId && !isCreateMode,
  });

  const { data: allManuals = [] } = useQuery<ProductManual[]>({
    queryKey: ["/api/manuals"],
    enabled: !!itemId && !isCreateMode,
  });

  const linkManualMutation = useMutation({
    mutationFn: async (manualId: string) => {
      if (!manualMatchingEnabled) throw new Error("Manual matching is disabled in Settings.");
      await apiRequest("POST", `/api/items/${itemId}/manuals`, { manualId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "manuals"] });
      toast({ title: "Manual linked" });
    },
    onError: () => {
      toast({ title: "Failed to link manual", variant: "destructive" });
    },
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [showAddLink, setShowAddLink] = useState(false);
  const [linkName, setLinkName] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [isAddingLink, setIsAddingLink] = useState(false);

  const handleAddLink = async () => {
    if (!manualItemActionsEnabled || !itemId || !linkName.trim() || !linkUrl.trim()) return;
    setIsAddingLink(true);
    try {
      const res = await apiRequest("POST", "/api/manuals/add-link", { name: linkName.trim(), url: linkUrl.trim() });
      const manual = await res.json();
      await apiRequest("POST", `/api/items/${itemId}/manuals`, { manualId: manual.id });
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "manuals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      toast({ title: "Link added and linked to item" });
      setLinkName("");
      setLinkUrl("");
      setShowAddLink(false);
    } catch {
      toast({ title: "Failed to add link", variant: "destructive" });
    } finally {
      setIsAddingLink(false);
    }
  };

  const handleManualUpload = async (files: FileList) => {
    if (!manualItemActionsEnabled || !itemId || files.length === 0) return;
    setIsUploading(true);
    try {
      const uploadedIds: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const formData = new FormData();
        formData.append("file", file);
        formData.append("name", file.name.replace(/\.pdf$/i, ""));
        const res = await projectsFetch("/api/manuals/upload", {
          method: "POST",
          body: formData,
          credentials: "include",
        });
        if (!res.ok) throw new Error("Upload failed");
        const uploaded = await res.json();
        uploadedIds.push(uploaded.id);
        await apiRequest("POST", `/api/items/${itemId}/manuals`, { manualId: uploaded.id });
      }
      await apiRequest("POST", "/api/manuals/match", {});
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "manuals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      toast({ title: `${uploadedIds.length} manual${uploadedIds.length > 1 ? "s" : ""} uploaded and linked` });
    } catch {
      toast({ title: "Failed to upload manual", variant: "destructive" });
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const unlinkManualMutation = useMutation({
    mutationFn: async (linkId: string) => {
      if (!manualMatchingEnabled) throw new Error("Manual matching is disabled in Settings.");
      await apiRequest("DELETE", `/api/item-manuals/${linkId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "manuals"] });
      toast({ title: "Manual unlinked" });
    },
    onError: () => {
      toast({ title: "Failed to unlink manual", variant: "destructive" });
    },
  });

  const deleteManualMutation = useMutation({
    mutationFn: async (manualId: string) => {
      await apiRequest("DELETE", `/api/manuals/${manualId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "manuals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/manuals"] });
      toast({ title: "Manual deleted permanently" });
    },
    onError: () => {
      toast({ title: "Failed to delete manual", variant: "destructive" });
    },
  });

  const form = useForm<ItemFormValues>({
    resolver: zodResolver(itemFormSchema) as unknown as Resolver<ItemFormValues>, // zod 4 input/output types
    defaultValues: {
      location: "",
      system: "",
      itemType: "",
      itemName: "",
      itemDescription: "",
      brand: "",
      qtyRequired: 0,
      qtyOrdered: 0,
      qtyFromLocker: 0,
      costPerUnit: "",
      discount: "",
      pickupLocation1: "",
      pickupLocation2: "",
      lastUpdatedStatus1: "",
      lastUpdatedStatus2: "",
      inBinReady: "",
      binLabel: "",
      installLocation: "",
      installed: "",
      serialMacIp: "",
      warrantyReturnWindow: "",
      invoicePoNumber: "",
      comments: "",
      backend: "",
      category: "",
      whoSuppliesItem: "",
      vendor: "",
      orderDate: "",
      estimatedArrivalDate: "",
      actualArrivalDate: "",
      modelPartSku: "",
      testedProvisioned: "",
    },
  });

  useEffect(() => {
    if (isCreateMode) {
      form.reset({
        location: "",
        system: defaultSystem || "",
        itemType: "",
        itemName: "",
        itemDescription: "",
        brand: "",
        qtyRequired: 1,
        qtyOrdered: 0,
        qtyFromLocker: 0,
        costPerUnit: "",
        discount: "",
        pickupLocation1: "",
        pickupLocation2: "",
        lastUpdatedStatus1: "",
        lastUpdatedStatus2: "",
        inBinReady: "",
        binLabel: "",
        installLocation: "",
        installed: "",
        serialMacIp: "",
        warrantyReturnWindow: "",
        invoicePoNumber: "",
        comments: "",
        backend: "",
        category: "",
        whoSuppliesItem: "",
        vendor: "",
        orderDate: "",
        estimatedArrivalDate: "",
        actualArrivalDate: "",
        modelPartSku: "",
        testedProvisioned: "",
      });
    } else if (item) {
      form.reset({
        location: (item as any).location || "",
        system: item.system || "",
        itemType: item.itemType || "",
        itemName: item.itemName || "",
        itemDescription: (item as any).itemDescription || "",
        brand: item.brand || "",
        qtyRequired: item.qtyRequired || 0,
        qtyOrdered: item.qtyOrdered || 0,
        qtyFromLocker: item.qtyFromLocker || 0,
        costPerUnit: item.costPerUnit || "",
        discount: item.discount || "",
        pickupLocation1: item.pickupLocation1 || "",
        pickupLocation2: item.pickupLocation2 || "",
        lastUpdatedStatus1: item.lastUpdatedStatus1 || "",
        lastUpdatedStatus2: item.lastUpdatedStatus2 || "",
        inBinReady: item.inBinReady || "",
        binLabel: item.binLabel || "",
        installLocation: item.installLocation || "",
        installed: item.installed || "",
        serialMacIp: item.serialMacIp || "",
        warrantyReturnWindow: item.warrantyReturnWindow || "",
        invoicePoNumber: item.invoicePoNumber || "",
        comments: item.comments || "",
        backend: item.backend || "",
        category: item.category || "",
        whoSuppliesItem: item.whoSuppliesItem || "",
        vendor: item.vendor || "",
        orderDate: item.orderDate || "",
        estimatedArrivalDate: item.estimatedArrivalDate || "",
        actualArrivalDate: item.actualArrivalDate || "",
        modelPartSku: item.modelPartSku || "",
        testedProvisioned: item.testedProvisioned || "",
      });
    }
  }, [item, form, isCreateMode, defaultSystem]);

  const updateMutation = useMutation({
    mutationFn: async (data: ItemFormValues) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true });
      queryClient.invalidateQueries({ queryKey: ["/api/item-locations"] });
      toast({
        title: "Saved",
        description: "Item updated successfully",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to save item",
        variant: "destructive",
      });
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: ItemFormValues) => {
      return apiRequest("POST", `/api/projects/${projectId}/items`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      queryClient.invalidateQueries({ queryKey: ["/api/item-locations"] });
      toast({
        title: "Item added",
        description: "The item has been added to the project.",
      });
      form.reset();
      onClose();
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to add item. Please try again.",
        variant: "destructive",
      });
    },
  });

  const addCommentMutation = useMutation({
    mutationFn: async (content: string) => {
      return apiRequest("POST", `/api/items/${itemId}/comments`, { content });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId, "comments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "comment-counts"] });
      setNewComment("");
      toast({
        title: "Note added",
        description: "Your note has been saved.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to add note. Please try again.",
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: ItemFormValues) => {
    if (isCreateMode) {
      createMutation.mutate(data);
    } else {
      updateMutation.mutate(data);
    }
  };

  const getOptionsByType = (type: string) => {
    const options = dropdownOptions?.filter((opt) => opt.type === type && opt.isActive) || [];
    return type === "status" ? sortStatusOptionsForDisplay(options) : options;
  };

  const yesNoOptions = [
    { id: "yes", value: "Yes" },
    { id: "no", value: "No" },
    { id: "na", value: "N/A" },
  ];

  const readyOptions = [
    { id: "yes", value: "Yes" },
    { id: "no", value: "No" },
    { id: "na", value: "N/A" },
  ];

  const isOpen = isCreateMode || !!itemId;
  const isSaving = isCreateMode ? createMutation.isPending : updateMutation.isPending;

  return (
    <Sheet open={isOpen} onOpenChange={() => onClose()}>
      <SheetContent className="w-full sm:max-w-lg flex flex-col p-0 !h-full" onOpenAutoFocus={(e) => e.preventDefault()}>
        <SheetHeader className="px-6 pt-6 pb-4 shrink-0">
          <div className="flex items-center justify-between">
            <SheetTitle>{isCreateMode ? "Add New Item" : "Item Details"}</SheetTitle>
            {!isCreateMode && packageTrackingNumber && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 shrink-0"
                onClick={() => {
                  if (!externalAppLinksEnabled) return;
                  // ProTech OS: the ProTrack module, not the Replit app (ProTrack never read ?search; kept as-is).
                  window.open(`/protrack/?search=${encodeURIComponent(packageTrackingNumber)}`, '_blank');
                }}
                disabled={featureSettingsLoading || !externalAppLinksEnabled}
                title={externalAppLinksEnabled ? "Open Package Tracker" : "Outside-app links are disabled in Settings"}
                data-testid="button-track-item"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Track
              </Button>
            )}
          </div>
          <SheetDescription>
            {isCreateMode ? "Add a new material item to this project" : (item?.itemName || "Edit item information")}
          </SheetDescription>
        </SheetHeader>

        {!isCreateMode && itemLoading ? (
          <div className="space-y-4 px-6 py-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : (
          <Tabs defaultValue="details" className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <TabsList className="grid w-full grid-cols-4 mx-6 shrink-0" style={{ width: 'calc(100% - 3rem)' }}>
              <TabsTrigger value="details">Details</TabsTrigger>
              <TabsTrigger value="manuals" className="relative">
                Manuals
                {itemManuals.length > 0 && (
                  <Badge variant="secondary" className="ml-1 h-4 min-w-4 px-1 text-[10px]">{itemManuals.length}</Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
            </TabsList>

            <TabsContent value="details" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <ScrollArea className="flex-1 px-6">
                <Form {...form}>
                  <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 pb-20">
                    {!isCreateMode && (
                      <div className="mb-4" data-testid="inventory-status">
                        <p className="text-sm font-medium">Inventory status</p>
                        <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">
                          {item?.inventoryReservedNote || "No Inventory status"}
                        </p>
                      </div>
                    )}
                    <fieldset disabled={readOnly} className="space-y-4">
                    <div className="space-y-4">
                      <h4 className="text-sm font-medium text-muted-foreground">Basic Info</h4>
                      
                      <FormField
                        control={form.control}
                        name="itemName"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Item Name</FormLabel>
                            <FormControl>
                              <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" data-testid="input-item-name" />
                            </FormControl>
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={form.control}
                        name="itemDescription"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Description</FormLabel>
                            <FormControl>
                              <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" placeholder="Short description" data-testid="input-item-description" />
                            </FormControl>
                          </FormItem>
                        )}
                      />

                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="brand"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Brand</FormLabel>
                              <FormControl>
                                <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" placeholder="e.g. Sony, Samsung" data-testid="input-brand" />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="system"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>System</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="select-system">
                                    <SelectValue placeholder="Select system" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  {getOptionsByType("system").map((opt) => (
                                    <SelectItem key={opt.id} value={opt.value}>
                                      {opt.value}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                      </div>

                      <FormField
                        control={form.control}
                        name="location"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Location</FormLabel>
                            <FormControl>
                              <LocationCombobox
                                projectId={projectId}
                                value={field.value || ""}
                                onValueChange={field.onChange}
                                data-testid="input-location"
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />

                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="itemType"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Item Type</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="select-item-type">
                                    <SelectValue placeholder="Select type" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  {getOptionsByType("item_type").map((opt) => (
                                    <SelectItem key={opt.id} value={opt.value}>
                                      {opt.value}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="modelPartSku"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Model / Part # / SKU</FormLabel>
                              <FormControl>
                                <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" placeholder="e.g. ABC-123" data-testid="input-model-part-sku" />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>

                    </div>

                    <Separator />

                    <div className="space-y-4">
                      <h4 className="text-sm font-medium text-muted-foreground">Quantities & Cost</h4>
                      
                      <div className="grid grid-cols-3 gap-4">
                        <FormField
                          control={form.control}
                          name="qtyRequired"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Qty Required</FormLabel>
                              <FormControl>
                                <Input type="number" min="0" {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" inputMode="numeric" data-testid="input-qty-required" />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="qtyOrdered"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Qty Ordered</FormLabel>
                              <FormControl>
                                <Input type="number" min="0" {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" inputMode="numeric" data-testid="input-qty-ordered" />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="qtyFromLocker"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>From Locker</FormLabel>
                              <FormControl>
                                <Input type="number" min="0" {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" inputMode="numeric" data-testid="input-qty-from-locker" />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="costPerUnit"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Cost Per Unit (MSRP)</FormLabel>
                              <FormControl>
                                <Input 
                                  {...field} 
                                  onKeyDown={handleKeyboardDismiss}
                                  enterKeyHint="done"
                                  inputMode="decimal"
                                  placeholder="0.00"
                                  data-testid="input-cost-per-unit" 
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="discount"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Discount</FormLabel>
                              <FormControl>
                                <Input 
                                  {...field} 
                                  onKeyDown={handleKeyboardDismiss}
                                  enterKeyHint="done"
                                  inputMode="decimal"
                                  placeholder="0.00"
                                  data-testid="input-discount" 
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>

                    <Separator />

                    <div className="space-y-4">
                      <h4 className="text-sm font-medium text-muted-foreground">Status & Location</h4>

                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={form.control}
                          name="pickupLocation1"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Pickup Location</FormLabel>
                              <FormControl>
                                <ComboboxWithAdd
                                  options={getOptionsByType("pickup_location")}
                                  value={field.value || ""}
                                  onValueChange={field.onChange}
                                  placeholder="Select location"
                                  optionType="pickup_location"
                                  data-testid="select-pickup-location-1"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="lastUpdatedStatus1"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Delivery Status</FormLabel>
                              <FormControl>
                                <ComboboxWithAdd
                                  options={getOptionsByType("status")}
                                  value={field.value || ""}
                                  onValueChange={(value) => {
                                    if (value.toLowerCase() === "couriered" && field.value?.toLowerCase() !== "couriered") {
                                      form.setValue("pickupLocation1", "On-Site", { shouldDirty: true });
                                    }
                                    field.onChange(value);
                                  }}
                                  placeholder="Select status"
                                  optionType="status"
                                  data-testid="select-status-1"
                                />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>

                    </div>

                    <Separator />

                    </fieldset>

                    {!readOnly && (
                      <div className="fixed bottom-0 left-0 right-0 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] bg-background border-t sm:left-auto sm:w-full sm:max-w-lg">
                        <Button 
                          type="submit" 
                          className="w-full gap-2"
                          disabled={isSaving}
                          data-testid="button-save-item"
                        >
                          {isSaving ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4" />
                          )}
                          {isCreateMode ? "Add Item" : "Save Changes"}
                        </Button>
                      </div>
                    )}
                  </form>
                </Form>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="manuals" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <ScrollArea className="flex-1 px-6">
                <div className="space-y-4 pb-4">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf"
                    multiple
                    className="hidden"
                    onChange={(e) => e.target.files && handleManualUpload(e.target.files)}
                    data-testid="input-upload-manual"
                  />
                  {!readOnly && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        className="flex-1 gap-2"
                        onClick={() => fileInputRef.current?.click()}
                         disabled={featureSettingsLoading || !manualItemActionsEnabled || isUploading}
                         title={manualItemActionsEnabled ? "Upload and link a manual to this item" : "Manual uploads and matching must be enabled in Settings"}
                        data-testid="button-upload-manual"
                      >
                        {isUploading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Upload className="h-4 w-4" />
                        )}
                        {isUploading ? "Uploading..." : "Upload PDF"}
                      </Button>
                      <Button
                        variant="outline"
                        className="flex-1 gap-2"
                        onClick={() => setShowAddLink(!showAddLink)}
                        disabled={featureSettingsLoading || !manualItemActionsEnabled}
                        title={manualItemActionsEnabled ? "Add and link an outside-app manual" : "Manual uploads and matching must be enabled in Settings"}
                        data-testid="button-add-link"
                      >
                        <Link2 className="h-4 w-4" />
                        Add Link
                      </Button>
                    </div>
                  )}

                  {showAddLink && !readOnly && (
                    <div className="space-y-2 p-3 border rounded-md bg-muted/50">
                      <Input
                        placeholder="Link name (e.g. Product Manual)"
                        value={linkName}
                        onChange={(e) => setLinkName(e.target.value)}
                        data-testid="input-link-name"
                      />
                      <Input
                        placeholder="URL (https://...)"
                        value={linkUrl}
                        onChange={(e) => setLinkUrl(e.target.value)}
                        data-testid="input-link-url"
                      />
                      <div className="flex gap-2">
                        <Button
                          className="flex-1 gap-2"
                          onClick={handleAddLink}
                         disabled={featureSettingsLoading || !manualItemActionsEnabled || isAddingLink || !linkName.trim() || !linkUrl.trim()}
                         title={manualItemActionsEnabled ? "Save and link an outside-app manual" : "Manual uploads and matching must be enabled in Settings"}
                          data-testid="button-save-link"
                        >
                          {isAddingLink ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                          Save Link
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => { setShowAddLink(false); setLinkName(""); setLinkUrl(""); }}
                          data-testid="button-cancel-link"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  )}

                  {itemManuals.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium text-muted-foreground">Linked Manuals</h4>
                      {[...itemManuals].sort((a, b) => a.manual.name.localeCompare(b.manual.name)).map((im) => (
                        <div key={im.id} className="flex items-center gap-3 p-3 bg-muted rounded-md" data-testid={`linked-manual-${im.id}`}>
                          <div className={`rounded p-1.5 shrink-0 ${im.manual.fileName === "__link__" ? "bg-blue-100 dark:bg-blue-900/30" : "bg-red-100 dark:bg-red-900/30"}`}>
                            {im.manual.fileName === "__link__" ? (
                              <ExternalLink className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                            ) : (
                              <FileText className="h-4 w-4 text-red-600 dark:text-red-400" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <a
                              href={manualsEnabled ? projectsUrl(im.manual.fileUrl) : undefined}
                              target={manualsEnabled ? "_blank" : undefined}
                              rel="noopener noreferrer"
                              title={manualsEnabled ? "Open manual" : "Product manuals are disabled in Settings"}
                              className="text-sm font-medium hover:underline truncate block"
                              data-testid={`link-manual-${im.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!manualsEnabled) {
                                  e.preventDefault();
                                  return;
                                }
                                window.open(projectsUrl(im.manual.fileUrl), "_blank");
                                e.preventDefault();
                              }}
                            >
                              {im.manual.name}
                            </a>
                          </div>
                          {im.matchScore && (
                            <Badge variant="outline" className="text-xs shrink-0">
                              {im.matchScore}% match
                            </Badge>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-foreground shrink-0"
                            onClick={() => unlinkManualMutation.mutate(im.id)}
                             disabled={featureSettingsLoading || !manualMatchingEnabled || unlinkManualMutation.isPending}
                             title={manualMatchingEnabled ? "Unlink from item" : "Manual matching is disabled in Settings"}
                            data-testid={`button-unlink-manual-${im.id}`}
                          >
                            <Unlink className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-destructive hover:text-destructive shrink-0"
                            onClick={() => {
                              if (confirm("Permanently delete this manual? It will be removed from all items.")) {
                                deleteManualMutation.mutate(im.manual.id);
                              }
                            }}
                            disabled={deleteManualMutation.isPending}
                            title="Delete manual permanently"
                            data-testid={`button-delete-manual-${im.manual.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {itemManuals.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-6 text-center">
                      <BookOpen className="h-8 w-8 text-muted-foreground/50 mb-2" />
                      <p className="text-sm text-muted-foreground">No manuals linked</p>
                      <p className="text-xs text-muted-foreground mt-1">Link a manual from the list below</p>
                    </div>
                  )}

                  <Separator />

                  <div>
                    <h4 className="text-sm font-medium text-muted-foreground mb-2">Available Manuals</h4>
                    {allManuals.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-4">
                        No manuals uploaded yet. Go to Product Manuals to upload PDFs.
                      </p>
                    ) : (
                      <div className="space-y-1">
                        {allManuals
                          .filter(m => !itemManuals.some(im => im.manualId === m.id))
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map((manual) => (
                            <div
                              key={manual.id}
                              className={`flex items-center gap-3 p-2 rounded-md hover:bg-muted ${manualMatchingEnabled ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}
                              onClick={() => manualMatchingEnabled && linkManualMutation.mutate(manual.id)}
                              title={manualMatchingEnabled ? "Link manual to this item" : "Manual matching is disabled in Settings"}
                              data-testid={`button-link-manual-${manual.id}`}
                            >
                              <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                              <span className="text-sm flex-1 truncate">{manual.name}</span>
                              <Plus className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="activity" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <ScrollArea className="flex-1 px-6">
                <div className="space-y-4 pb-4">
                  {activityLog?.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-8 text-center">
                      <Clock className="h-8 w-8 text-muted-foreground mb-2" />
                      <p className="text-sm text-muted-foreground">No activity yet</p>
                    </div>
                  ) : (
                    activityLog?.map((log) => (
                      <div key={log.id} className="flex gap-3 text-sm">
                        <div className="h-2 w-2 mt-2 rounded-full bg-primary shrink-0" />
                        <div className="space-y-1">
                          <p>
                            <span className="font-medium">{log.userName || "Unknown"}</span>
                            {" changed "}
                            <span className="font-medium">{log.fieldName}</span>
                            {log.oldValue && (
                              <>
                                {" from "}
                                <span className="text-muted-foreground">{log.oldValue}</span>
                              </>
                            )}
                            {" to "}
                            <span className="font-medium">{log.newValue}</span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {log.createdAt && formatDistanceToNow(new Date(log.createdAt), { addSuffix: true })}
                          </p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </ScrollArea>
            </TabsContent>

          </Tabs>
        )}
      </SheetContent>
    </Sheet>
  );
}
