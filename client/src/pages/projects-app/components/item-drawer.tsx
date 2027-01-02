import { atLeast } from '@shared/modules';
import { EquipmentPlans } from './equipment-plans';
import { hours } from './project-labor';
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useEffect, useState, useRef, useId } from "react";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { queryClient as osClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { formatCents } from "@shared/proposals/money";
import { useIsPhone } from "@/components/ds/use-phone";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Save, Clock, MessageSquare, Plus, ExternalLink, FileText, BookOpen, Upload, Unlink, X, Link2 } from "lucide-react";
import type { Item, ItemActivityLog, ItemComment, DropdownOption, ItemManualWithDetails, ProductManual } from "@shared/schema/projects";
import { apiRequest, queryClient, projectsFetch, projectsUrl } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";
import { LocationCombobox } from "@/pages/projects-app/components/location-combobox";
import { ComboboxWithAdd } from "@/pages/projects-app/components/combobox-with-add";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { inventoryStatus, materialError, mustUnstage, stageSnapshot, unstageFirst } from "../lib/material-inventory";

const itemFormSchema = z.object({
  location: z.string().optional(),
  system: z.string().optional(),
  itemType: z.string().optional(),
  itemName: z.string().optional(),
  itemDescription: z.string().optional(),
  brand: z.string().optional(),
  prewireHoursPerUnit: z.number().min(0).max(1000000).nullable().optional(),
  installHoursPerUnit: z.number().min(0).max(1000000).nullable().optional(),
  programmingHoursPerUnit: z.number().min(0).max(1000000).nullable().optional(),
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
type ItemDetail = Item & { msrpCents?: number | null; ourCostCents?: number | null };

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
  // Project managers can manage materials without being OS administrators.
  const { data: auth } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, osClient);
  const osAdmin = auth?.user?.isAdmin === true;
  const { features, isLoading: featureSettingsLoading } = useFeatureSettings();
  const externalAppLinksEnabled = Boolean(features?.external_app_links && features?.package_tracker_app);
  const manualsEnabled = Boolean(features?.manuals);
  const manualUploadsEnabled = Boolean(features?.manual_uploads);
  const manualMatchingEnabled = Boolean(features?.manual_matching);
  const manualItemActionsEnabled = manualUploadsEnabled && manualMatchingEnabled;
  const isCreateMode = mode === "create";
  // A deliberate zero can equal the displayed default, so track actual input.
  const orderedEdited = useRef(false);
  const phone = useIsPhone();
  const [saved, setSaved] = useState(false);
  useEffect(() => { setSaved(false); }, [itemId]);
  useEffect(() => {
    if (!saved) return;
    const timeout = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(timeout);
  }, [saved]);
  const [newComment, setNewComment] = useState("");

  const { data: item, isLoading: itemLoading } = useQuery<ItemDetail>({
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
      prewireHoursPerUnit: null,
      installHoursPerUnit: null,
      programmingHoursPerUnit: null,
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
    orderedEdited.current = false;
    if (isCreateMode) {
      form.reset({
        location: "",
        system: defaultSystem || "",
        itemType: "",
        itemName: "",
        itemDescription: "",
        brand: "",
        qtyRequired: 1,
        prewireHoursPerUnit: null,
        installHoursPerUnit: null,
        programmingHoursPerUnit: null,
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
        prewireHoursPerUnit: item.prewireHoursPerUnit ?? null,
        installHoursPerUnit: item.installHoursPerUnit ?? null,
        programmingHoursPerUnit: item.programmingHoursPerUnit ?? null,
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
      if (!item) throw new Error("Item unavailable");
      return apiRequest("PATCH", `/api/items/${itemId}`, { ...data, expectedStage: stageSnapshot(item) });
    },
    onSuccess: () => {
      orderedEdited.current = false;
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true });
      queryClient.invalidateQueries({ queryKey: ["/api/item-locations"] });
      // A phone toast would cover the popup's close button.
      if (phone) setSaved(true);
      else toast({ title: "Saved", description: "Item updated successfully" });
    },
    onError: (error) => {
      // Preserve the form draft on conflict. The list behind it must still refresh.
      void queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      toast({
        title: "Could not save item",
        description: materialError(error, "Reopen the item to check for changes before retrying."),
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

  const { dirtyFields } = form.formState;
  const onSubmit = (values: ItemFormValues) => {
    // Never submit hidden defaults or overwrite newer estimates from a proposal
    // when someone only changed a quantity or status.
    const data = { ...values };
    if (!osAdmin || !dirtyFields.costPerUnit) delete data.costPerUnit;
    if (!osAdmin || !dirtyFields.discount) delete data.discount;
    if (!isCreateMode) {
      // Staging is changed in the materials list. A stale form must never replay it.
      delete data.inBinReady;
      if (!dirtyFields.qtyFromLocker) delete data.qtyFromLocker;
      if (!dirtyFields.qtyRequired) delete data.qtyRequired;
      if (!dirtyFields.modelPartSku) delete data.modelPartSku;
      if (!dirtyFields.itemName) delete data.itemName;
      if (!dirtyFields.lastUpdatedStatus1) delete data.lastUpdatedStatus1;
      if (item && inventoryStatus(data.lastUpdatedStatus1) && mustUnstage(item)) {
        form.setError("lastUpdatedStatus1", { message: unstageFirst });
        return;
      }
      if (!dirtyFields.prewireHoursPerUnit) delete data.prewireHoursPerUnit;
      if (!dirtyFields.installHoursPerUnit) delete data.installHoursPerUnit;
      if (!dirtyFields.programmingHoursPerUnit) delete data.programmingHoursPerUnit;
    }
    if (isCreateMode) {
      createMutation.mutate(data);
    } else {
      updateMutation.mutate({ ...data, qtyOrdered: orderedEdited.current ? data.qtyOrdered : undefined });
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

  const formId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const Panel = phone ? Dialog : Sheet;
  const PanelContent = phone ? DialogContent : SheetContent;
  const PanelHeader = phone ? DialogHeader : SheetHeader;
  const PanelTitle = phone ? DialogTitle : SheetTitle;
  const PanelDescription = phone ? DialogDescription : SheetDescription;

  return (
    <Panel open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <PanelContent
        className={phone
          ? "flex h-[88dvh] flex-col gap-0 overflow-hidden p-0"
          : "flex h-full! w-full flex-col p-0 sm:max-w-lg"}
        onOpenAutoFocus={event => {
          // Announce the panel without scrolling the form or opening the phone keyboard.
          event.preventDefault();
          titleRef.current?.focus({ preventScroll: true });
        }}
        data-testid="project-item-editor"
      >
        <PanelHeader className="shrink-0 px-4 py-3 pr-12 md:px-6 md:pt-6 md:pb-4">
          <div className="flex items-center justify-between">
            <PanelTitle ref={titleRef} tabIndex={-1}>{isCreateMode ? "Add New Item" : "Item Details"}</PanelTitle>
            {!isCreateMode && packageTrackingNumber && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 shrink-0"
                onClick={() => {
                  if (!externalAppLinksEnabled) return;
                  // ProTech OS: the ProTrack module, not the Replit app (ProTrack never read ?search; kept as-is).
                  window.open(`/protrack/?q=${encodeURIComponent(packageTrackingNumber)}`, '_blank');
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
          <PanelDescription className="line-clamp-2 break-words">
            {isCreateMode ? "Add a new material item to this project" : (item?.itemName || "Edit item information")}
          </PanelDescription>
        </PanelHeader>

        {!isCreateMode && itemLoading ? (
          <div className="space-y-4 px-6 py-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : (
          <Tabs defaultValue="details" className="@container flex-1 flex flex-col min-h-0 overflow-hidden">
            <TabsList className="mx-3 grid h-11 shrink-0 @max-[15rem]:mx-2 md:mx-6 md:h-9 max-md:[&>button]:text-xs">
              <TabsTrigger value="details">Details</TabsTrigger>
              <TabsTrigger value="manuals" className="relative">
                Manuals
                {itemManuals.length > 0 && (
                  <Badge variant="secondary" density="compact" className="ml-1">{itemManuals.length}</Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
            </TabsList>

            <TabsContent value="details" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 md:px-6">
                <Form {...form}>
                  <form id={formId} onChange={() => setSaved(false)} onSubmit={form.handleSubmit(onSubmit)} className="space-y-3 pb-4 md:space-y-4 max-md:[&_label]:text-xs max-md:[&_label]:block max-md:[&_button[role=combobox]]:mb-0 max-md:[&_h4]:text-[13px] max-md:[&_button[role=combobox]]:px-2">
                    {!isCreateMode && (
                      <div className="flex flex-wrap items-baseline gap-x-2 rounded-lg bg-muted/60 px-3 py-2 max-md:[&_p]:text-xs" data-testid="inventory-status">
                        <p className="text-sm font-medium">Inventory status</p>
                        <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">
                          {item?.inventoryReservedNote || "No update"}
                        </p>
                        {itemId && item?.projectId === projectId && auth?.user && atLeast(auth.user.access.layout ?? 'none', 'view') && (
                          <EquipmentPlans userId={auth.user.id} itemId={itemId} />
                        )}
                      </div>
                    )}
                    <fieldset disabled={readOnly} className="min-w-0 space-y-3 md:space-y-4 max-md:[&>div]:space-y-2.5">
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

                      <div className="grid grid-cols-2 items-end gap-2 md:gap-4">
                        <FormField
                          control={form.control}
                          name="brand"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Brand</FormLabel>
                              <FormControl>
                                <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" placeholder="e.g. Sony" data-testid="input-brand" />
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
                                    <SelectValue placeholder="Select system">{field.value}</SelectValue>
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

                      <div className="grid grid-cols-2 items-end gap-2 md:gap-4">
                        <FormField
                          control={form.control}
                          name="itemType"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Item Type</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="select-item-type">
                                    <SelectValue placeholder="Select type">{field.value}</SelectValue>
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
                      <h4 className="text-sm font-medium text-muted-foreground">{osAdmin ? "Quantities and unit prices" : "Quantities"}</h4>

                      <div className="grid grid-cols-3 items-end gap-2 md:gap-4">
                        <FormField
                          control={form.control}
                          name="qtyRequired"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Required</FormLabel>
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
                              <FormLabel>Ordered</FormLabel>
                              <FormControl>
                                <Input type="number" min="0" {...field} onInput={() => { orderedEdited.current = true; }}
                                  onKeyDown={handleKeyboardDismiss} enterKeyHint="done" inputMode="numeric" data-testid="input-qty-ordered" />
                              </FormControl>
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="qtyFromLocker"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>From Inventory</FormLabel>
                              <FormControl>
                                <Input type="number" min="0" {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done" inputMode="numeric" data-testid="input-qty-from-locker" />
                              </FormControl>
                            </FormItem>
                          )}
                        />
                      </div>

                      {osAdmin && !isCreateMode && (
                        <dl className="grid grid-cols-2 gap-2 md:gap-4" data-testid="item-unit-prices">
                          {([["MSRP", item?.msrpCents], ["Our cost", item?.ourCostCents]] as const).map(([label, cents]) => (
                            <div key={label} className="min-w-0">
                              <dt className="text-small text-ink-muted">{label}</dt>
                              <dd className="text-body-strong tabular-nums [overflow-wrap:anywhere]">
                                {cents == null ? "Unavailable" : formatCents(cents)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      {osAdmin && !readOnly && (
                        <details>
                          <DisclosureSummary>Edit project costs</DisclosureSummary>
                          <div className="grid grid-cols-2 items-end gap-2 md:gap-4">
                            {([["costPerUnit", "Recorded unit cost", "input-cost-per-unit"], ["discount", "Line discount", "input-discount"]] as const)
                              .map(([name, label, testId]) => (
                                <FormField key={name} control={form.control} name={name} render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>{label}</FormLabel>
                                    <FormControl>
                                      <Input {...field} onKeyDown={handleKeyboardDismiss} enterKeyHint="done"
                                        inputMode="decimal" placeholder="0.00" data-testid={testId} />
                                    </FormControl>
                                  </FormItem>
                                )} />
                              ))}
                          </div>
                        </details>
                      )}
                    </div>

                    <div className="@container space-y-3 border-t-2 pt-3">
                      <h4 className="text-sm font-semibold">Estimated hours per unit</h4>
                      <div className="grid grid-cols-3 items-end gap-2 @max-sm:gap-x-1.5 @max-[15rem]:grid-cols-1 md:gap-4">
                        {(["prewireHoursPerUnit", "installHoursPerUnit", "programmingHoursPerUnit"] as const).map(name => (
                          <FormField key={name} control={form.control} name={name} render={({ field }) => (
                            <FormItem className="@max-[15rem]:grid-cols-2 @max-[15rem]:items-center">
                              <FormLabel>{name === "prewireHoursPerUnit" ? "Prewire" : name === "installHoursPerUnit" ? "Install" : "Programming"}</FormLabel>
                              <FormControl>
                                {readOnly ? (
                                  <span className="block text-body font-medium tabular-nums" data-testid={name}>{hours(field.value ?? null)}</span>
                                ) : (
                                <Input variant="decimal" type="number" inputMode="decimal" step="any" min="0" max="1000000"
                                  placeholder="—" {...field} value={field.value == null ? "" : Number(field.value.toFixed(6))}
                                  onChange={e => field.onChange(e.target.value === "" ? null : e.target.valueAsNumber)}
                                  onKeyDown={handleKeyboardDismiss} enterKeyHint="done" data-testid={name} />
                                )}
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                        ))}
                      </div>
                      {!readOnly && <p className="text-small text-ink-muted">Leave blank if unknown. Enter 0 if no time is needed.</p>}
                    </div>
                    <div className="space-y-3 border-t pt-3">
                      <h4 className="text-sm font-semibold">Status & Location</h4>

                      <div className="grid grid-cols-1 items-end gap-2 min-[420px]:grid-cols-2 md:gap-4">
                        <FormField
                          control={form.control}
                          name="pickupLocation1"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Pickup</FormLabel>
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
                                    if (item && mustUnstage(item) && inventoryStatus(value)) {
                                      form.setError("lastUpdatedStatus1", { message: unstageFirst });
                                      return;
                                    }
                                    form.clearErrors("lastUpdatedStatus1");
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
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>

                      {!readOnly && features?.inventory_app && (
                        <p className="text-small text-ink-muted">
                          Only Inventory status reserves stock.{features.inventory_webhook && " Staging deducts it once."}
                        </p>
                      )}
                    </div>

                    </fieldset>
                  </form>
                </Form>
              </div>
              {!readOnly && (
                <div className="relative shrink-0 border-t px-4 py-3 shadow-[0_-5px_14px_rgba(0,0,0,0.06)] md:pb-[calc(1rem+env(safe-area-inset-bottom))]">
                  <Button
                    type="submit"
                    form={formId}
                    aria-live="polite"
                    className="w-full gap-2"
                    disabled={isSaving}
                    data-testid="button-save-item"
                  >
                    {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                    {isCreateMode ? "Add Item" : saved && !isSaving ? "Saved" : "Save Changes"}
                  </Button>
                </div>
              )}
            </TabsContent>

            <TabsContent value="manuals" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 md:px-6">
                <div className="space-y-4 pb-4">
                  <Input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf"
                    multiple
                    hidden
                    onChange={(e) => e.target.files && handleManualUpload(e.target.files)}
                    data-testid="input-upload-manual"
                  />
                  {!readOnly && !featureSettingsLoading && !manualItemActionsEnabled && (
                    <p className="text-sm text-muted-foreground">
                      {manualMatchingEnabled ? "Manual uploads are off." : "Manual matching is off. Linking and unlinking are unavailable."}
                    </p>
                  )}
                  {!readOnly && manualItemActionsEnabled && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        inset={phone ? "tight" : "standard"} className="min-w-0 flex-1 gap-2 max-md:gap-1"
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
                        inset={phone ? "tight" : "standard"} className="min-w-0 flex-1 gap-2 max-md:gap-1"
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
                        aria-label="Link name"
                        data-testid="input-link-name"
                      />
                      <Input
                        placeholder="URL (https://...)"
                        value={linkUrl}
                        onChange={(e) => setLinkUrl(e.target.value)}
                        aria-label="Link URL"
                        data-testid="input-link-url"
                      />
                      <div className="flex gap-2">
                        <Button
                          inset={phone ? "tight" : "standard"} className="min-w-0 flex-1 gap-2 max-md:gap-1"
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
                          aria-label="Cancel adding link"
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
                        <div key={im.id} className="flex flex-wrap items-center gap-2 p-2 bg-muted rounded-md [&>div.flex-1]:min-w-24" data-testid={`linked-manual-${im.id}`}>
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
                              className="text-sm font-medium hover:underline block [overflow-wrap:anywhere]"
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
                            <Badge variant="outline" className="shrink-0">
                              {im.matchScore}% match
                            </Badge>
                          )}
                          {!readOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              inset="compact" className="shrink-0 gap-1"
                              onClick={() => unlinkManualMutation.mutate(im.id)}
                              disabled={featureSettingsLoading || !manualMatchingEnabled || unlinkManualMutation.isPending}
                              aria-label={`Unlink ${im.manual.name} from this item`}
                              data-testid={`button-unlink-manual-${im.id}`}
                            >
                              <Unlink className="size-4" /> Unlink
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {itemManuals.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-6 text-center">
                      <BookOpen className="h-8 w-8 text-muted-foreground/50 mb-2" />
                      <p className="text-sm text-muted-foreground">No manuals linked</p>
                      {!readOnly && manualMatchingEnabled && <p className="text-xs text-muted-foreground mt-1">Link a manual from the list below</p>}
                    </div>
                  )}

                  {!readOnly && manualMatchingEnabled && <div className="border-t pt-3">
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
                            <Button surface="picker-row"
                              key={manual.id}
                              type="button"
                              disabled={linkManualMutation.isPending}
                              onClick={() => linkManualMutation.mutate(manual.id)}
                              aria-label={`Link ${manual.name} to this item`}
                              data-testid={`button-link-manual-${manual.id}`}
                            >
                              <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                              <span className="min-w-0 text-sm flex-1 [overflow-wrap:anywhere]">{manual.name}</span>
                              <Plus className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            </Button>
                          ))}
                      </div>
                    )}
                  </div>}
                </div>
              </div>
            </TabsContent>

            <TabsContent value="activity" className="flex-1 min-h-0 mt-4 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 md:px-6">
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
              </div>
            </TabsContent>

          </Tabs>
        )}
      </PanelContent>
    </Panel>
  );
}
