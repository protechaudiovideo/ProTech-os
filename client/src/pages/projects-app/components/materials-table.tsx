import { cn } from "@/lib/utils";
import { ChoiceField } from '@/components/ui/choice-field';
import { hours, LaborLine } from "./project-labor";
import { laborQuantity, laborSummary, plannedLaborSummary } from "@shared/projects/labor";
import { canStageItem, equipmentStatusLabel, isClientSupplied } from "@shared/projects/equipment-status";
import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { DropdownOption } from "@shared/schema/projects";
import { isDroppedItem } from "@shared/projects/item-visibility";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge, type StatusTone } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MoreHorizontal, ChevronDown, Info, CheckCircle2, Circle, Clock3, Package, PackageCheck, PackagePlus, ChevronUp, Pencil, Truck, Copy, AlertCircle, Boxes } from "lucide-react";
import type { ProjectItemView as Item } from "@shared/schema/projects";
import type { ProjectStockLine } from "@shared/inventory/reservation-overview";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { COLOR_CSS_MAP } from "@/pages/projects-app/lib/status-colors";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { MobilePicker } from "@/pages/projects-app/components/mobile-picker";
import { useFeatureSettings } from "../hooks/use-feature-settings";
import { inventoryChoice, inventoryStatus, materialError, mustUnstage, stageSnapshot, unstageFirst } from "../lib/material-inventory";

// Give display values and native editors the same space. The wrapper clips
// only the unscaled layout box. Its inset focus ring stays visible.
// Keep a single field height across quantities and pickup locations.
const compactField = "relative block h-[35px] min-w-0 overflow-clip rounded-full bg-muted/80 focus-within:ring-1 focus-within:ring-inset focus-within:ring-primary";
// The three mobile material editors are fitted to the read-only 35px row. See projects-app.css.
const itemField = "project-item-field px-1 font-medium tabular-nums text-center";
const itemValue = "block h-[35px] truncate text-sm font-medium leading-[35px] tabular-nums";
const editor = "relative block h-[35px] @3xl:h-auto min-w-0 overflow-clip rounded-lg focus-within:bg-muted/80 focus-within:ring-1 focus-within:ring-inset focus-within:ring-primary";

interface PackageMatch {
  itemId: string;
  itemName: string;
  packageName: string;
  trackingNumber: string;
  carrier: string;
  packageStatus: string;
  mappedStatus: string;
  updated: boolean;
  score: number;
}

interface MaterialsTableProps {
  canEdit: boolean;
  planned?: boolean;
  items: Item[];
  onItemClick: (itemId: string, readOnly?: boolean) => void;
  projectId: string;
  isEditMode?: boolean;
  editLayout?: "quick" | "all";
  expandedItemId?: string | null;
  onExpandItem?: (itemId: string | null) => void;
  onStageItems?: (items: Item[]) => void;
  stagingPending?: boolean;
  stockLines?: ReadonlyMap<string, ProjectStockLine>;
  selectedItems?: Set<string>;
  onToggleSelect?: (itemId: string) => void;
  onBatchSelect?: (itemIds: string[], selected: boolean) => void;
  packageMatches?: Map<string, PackageMatch>;
}

function QuantitySummary({ item }: { item: Item }) {
  const required = item.qtyRequired ?? 0;
  const ordered = item.qtyOrdered ?? 0;
  const pickup = item.pickupLocation1 || "—";
  return (
    <span title={`${required} required · ${ordered} ordered · ${pickup}`} data-testid={`quantity-summary-${item.id}`}>
      <span className="sr-only">Required </span><span data-testid={`text-qty-required-${item.id}`}>{required}</span>/<span className="sr-only">Ordered </span><span data-testid={`text-qty-ordered-${item.id}`}>{ordered}</span>
      {" · "}<span className="sr-only">Pickup </span><span data-testid={`text-pickup-${item.id}`}>{pickup}</span>
    </span>
  );
}

// Keep the underlying delivery, staging and installation fields independent.
// An exception stays visible even when the item was previously installed.
function lineStatus(item: Item) {
  const status = equipmentStatusLabel(item.lastUpdatedStatus1);
  const label = status && status !== "-" && status !== "- -" ? status : "";
  if (/back\s?order|delay|issue|returned|cancel/i.test(label)) {
    return { label, Icon: AlertCircle, color: "text-danger" };
  }
  if (item.installed === "Yes") return { label: "Installed", Icon: CheckCircle2, color: "text-ok" };
  if (item.inBinReady === "Yes") return { label: "Staged", Icon: Package, color: "text-ok" };
  if (item.inBinReady === "Taken") return { label: "Taken", Icon: Truck, color: "text-brand" };
  if (isClientSupplied(status, item.whoSuppliesItem)) {
    return { label: "Client supplied", Icon: Package, color: "text-ink-muted" };
  }
  if (inventoryStatus(status)) return { label: "Inventory", Icon: Boxes, color: "text-brand" };
  if (item.fulfilledFromInventory) return { label: "Fulfilled", Icon: CheckCircle2, color: "text-ok" };
  if (!label || label.toLowerCase() === "not ordered") {
    if ((item.qtyOrdered ?? 0) + (item.qtyFromLocker ?? 0) < (item.qtyRequired ?? 0)) {
      return { label: "To order", Icon: Clock3, color: "text-warn" };
    }
    if (!label) return { label: "Unstaged", Icon: Package, color: "text-ink-muted" };
  }
  return { label, Icon: Truck, color: "text-brand" };
}

export function MaterialsTable({
  canEdit, items: allItems, planned = false, onItemClick, projectId,
  isEditMode = false, selectedItems = new Set(), onToggleSelect, onBatchSelect, packageMatches,
  editLayout = "quick", expandedItemId, onExpandItem, onStageItems, stagingPending = false, stockLines,
}: MaterialsTableProps) {
  // PRO-303 option F: never render dropped rows (qty 0, never ordered),
  // on desktop or mobile, even if a caller passes them in.
  const items = allItems.filter((item) => !isDroppedItem(item));
  const { toast } = useToast();
  const { features } = useFeatureSettings();
  const inventoryHint = (item: Item, compact = false) => {
    if (!features?.inventory_app || !inventoryStatus(item.lastUpdatedStatus1) || !canStageItem(item)) return "";
    const line = stockLines?.get(item.id);
    if (line && line.inBinReady === item.inBinReady &&
        (line.updatedAt ? Date.parse(line.updatedAt) : null) === (item.updatedAt ? +new Date(item.updatedAt) : null)) {
      if (line.status === "staged") return line.quantity + " deducted" + (!compact && line.canUndo ? " · Unstage to restore" : "");
      if (line.status === "reserved") return line.quantity + " reserved" + (compact ? "" : " · Stage to deduct");
      return compact ? "Check stock" : line.reason || "Check stock";
    }
    if (!features.inventory_webhook) return "Deductions off";
    if (item.inBinReady === "Yes") return "";
    if (item.inBinReady === "Taken" || item.installed === "Yes") return "";
    return "Stage to deduct";
  };
  const renderInventoryHint = (item: Item) => {
    const hint = inventoryHint(item);
    if (!hint) return null;
    const review = stockLines?.get(item.id)?.status === "review";
    return (
      <span className={cn("shrink-0 tabular-nums @3xl:hidden @4xl:inline", review ? "text-warn" : "text-ink-muted")}
        title={hint} data-testid={`inventory-hint-${item.id}`}>
        <span aria-hidden>· </span>
        <span className="hidden @5xl:inline">{review ? "Check stock" : hint}</span>
        <span className="@5xl:hidden">{inventoryHint(item, true)}</span>
      </span>
    );
  };
  const pendingDrawer = useRef<{ id: string; readOnly: boolean } | null>(null);

  const [mobilePicker, setMobilePicker] = useState<{
    type: "status";
    itemId: string;
    currentValue: string | null;
  } | null>(null);

  const { data: dropdownOptions = [] } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  const statusOptions = sortStatusOptionsForDisplay(
    dropdownOptions.filter(opt => opt.type === "status" && opt.isActive),
  );
  const statusColorMap = new Map<string, string>();
  statusOptions.forEach(opt => {
    if (opt.color && COLOR_CSS_MAP[opt.color]) {
      statusColorMap.set(opt.value.toLowerCase(), opt.color);
    }
  });
  const locationOptions = dropdownOptions
    .filter(opt => opt.type === "pickup_location" && opt.isActive)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

  const renderPickupLocation = (item: Item, layout: "mobile" | "desktop") => {
    const mobile = layout === "mobile";
    const values = Array.from(new Set([
      ...locationOptions.map(option => option.value),
      "On-Site",
      ...(item.pickupLocation1 ? [item.pickupLocation1] : []),
    ]));
    const select = (
      <ChoiceField
        data-native-editor="material-pickup"
        aria-label={`Pickup location for ${item.itemName || "item"}`}
        value={item.pickupLocation1 || ""}
        title={item.pickupLocation1 || "Not set"}
        onClick={event => event.stopPropagation()}
        onChange={event => updateItemMutation.mutate({
          itemId: item.id, updates: { pickupLocation1: event.target.value },
        })}
        className={mobile ? `${itemField} opacity-0 cursor-pointer` : "w-full"} density="compact"
        data-testid={`select-pickup-location-${item.id}`}
      >
        <option value="">Not set</option>
        {values.map(value => <option key={value} value={value}>{value}</option>)}
      </ChoiceField>
    );
    return mobile ? (
      // The invisible system picker is scaled to match the 14px display text.
      // Keep its native metrics, without a second chevron or control face.
      <span data-kit-off="" className={`${compactField} w-full`}>
        <span aria-hidden className={`${itemValue} relative px-3.5`}>{item.pickupLocation1 || "Not set"}</span>
        <ChevronDown aria-hidden className="absolute right-0.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
        {select}
      </span>
    ) : select;
  };

  const updateItemMutation = useMutation({
    mutationKey: ["/api/projects", projectId, "edit-item"],
    mutationFn: async ({ itemId, updates, expectedStage }: {
      itemId: string; updates: Partial<Item>; expectedStage?: ReturnType<typeof stageSnapshot>;
    }) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, { ...updates, expectedStage });
    },
    onMutate: async ({ itemId, updates }) => {
      await queryClient.cancelQueries({ queryKey: ["/api/projects", projectId, "items"] });
      const previousItems = queryClient.getQueryData<Item[]>(["/api/projects", projectId, "items"]);
      queryClient.setQueryData<Item[]>(["/api/projects", projectId, "items"], (old) =>
        old?.map((item) => item.id === itemId ? {
          ...item, ...updates,
          // Do not keep a previous stock decision while a new count or status is saving.
          ...("qtyRequired" in updates || "qtyOrdered" in updates || "lastUpdatedStatus1" in updates
            ? { fulfilledFromInventory: false } : {}),
        } : item)
      );
      return { previous: previousItems?.find(item => item.id === itemId) };
    },
    onError: (error, _vars, context) => {
      const previous = context?.previous;
      if (previous) {
        queryClient.setQueryData<Item[]>(["/api/projects", projectId, "items"], old =>
          old?.map(row => row.id === previous.id ? previous : row));
      }
      toast({
        title: "Could not update item",
        description: materialError(error),
        variant: "destructive",
      });
    },
    onSettled: (_response, _error, { itemId }) => Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/items", itemId] }),
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] }),
      queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true }),
    ]),
  });

  const duplicateItemMutation = useMutation({
    mutationFn: async (itemId: string) => {
      return apiRequest("POST", `/api/items/${itemId}/duplicate`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true });
      toast({ title: "Item duplicated" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to duplicate item", variant: "destructive" });
    },
  });

  const orderLabel = (item: Item) => {
    if (inventoryStatus(item.lastUpdatedStatus1)) return ["Inventory", inventoryHint(item)].filter(Boolean).join(". ");
    const status = equipmentStatusLabel(item.lastUpdatedStatus1) || "Not set";
    return item.fulfilledFromInventory ? `Fulfilled from inventory (${status})` : status;
  };

  const getStatusBadge = (item: Item) => {
    if (inventoryStatus(item.lastUpdatedStatus1)) {
      return <span className="inline-flex min-w-0 items-center gap-1 text-label text-brand">
        <Boxes aria-hidden className="hidden @xs:block" />Inventory
      </span>;
    }
    if (item.fulfilledFromInventory) {
      return <span title="Fulfilled from inventory" className="inline-flex min-w-0 items-center gap-1 text-label text-ok">
        <CheckCircle2 className="hidden @xs:block" />Fulfilled
      </span>;
    }
    const status = item.lastUpdatedStatus1;
    const trackingIcon = getTrackingIndicator(item.id, status);
    // Match exception statuses before "order", so a backorder cannot look like a normal shipment.
    const label = !status || status === "- -" || status === "-"
      ? (item.qtyOrdered ?? 0) + (item.qtyFromLocker ?? 0) < (item.qtyRequired ?? 0) ? "To order" : "Set status"
      : equipmentStatusLabel(status);
    const value = status?.trim().toLowerCase() ?? "";
    const tone: StatusTone =
      label === "To order" || value === "not ordered" ? "warn" :
      label === "Set status" || value === "client supplied" ? "neutral" :
      /backorder|back order|delay|issue|returned|cancel/.test(value) ? "danger" :
      /out for delivery|transit|ship/.test(value) ? "info" :
      /deliver|receiv|arrived|on-?site|locker|stock/.test(value) ? "ok" :
      /pick|ready|order|pending|hold/.test(value) ? "warn" : "neutral";
    // Preserve the user's configured status swatch, even for statuses outside the default list.
    const color = statusColorMap.get(value);
    const swatch = color ? COLOR_CSS_MAP[color] : undefined;
    if (value === "ordered" && !color) {
      return <span className="inline-flex min-w-0 items-center gap-1 text-label text-brand"><Truck className="@max-[16rem]:hidden" />{label}</span>;
    }
    return (
      <StatusBadge dot={false} tone={tone} title={label}
        className={cn("max-w-full min-w-0 justify-center", swatch?.bg, swatch?.text)}>
        {trackingIcon ?? <span className="hidden @xs:inline-flex">{tone === "warn" && value !== "ordered" ? <Clock3 /> : <Truck />}</span>}
        <span className="truncate">{label}</span>
      </StatusBadge>
    );
  };

  const getTrackingIndicator = (itemId: string, itemStatus?: string | null) => {
    if (!itemStatus?.toLowerCase().includes("staple")) return null;
    const match = packageMatches?.get(itemId);
    if (!match) return null;
    const formatStatus = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center shrink-0 text-ok" data-testid={`tracking-icon-${itemId}`}>
            <Truck className="h-3.5 w-3.5" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[250px]">
          <div className="text-xs space-y-1">
            <p className="font-medium">{match.packageName}</p>
            <p className="font-mono text-muted-foreground">{match.trackingNumber}</p>
            <p>{match.carrier.toUpperCase()} &middot; {formatStatus(match.packageStatus)}</p>
          </div>
        </TooltipContent>
      </Tooltip>
    );
  };

  const updateInstalledStatus = (itemId: string, installed: string) => {
    updateItemMutation.mutate({ itemId, updates: { installed } });
  };

  const NA_STATUSES = ["couriered", "client supplied", "on-site", "onsite", "returned"];

  const updateStatus = (itemId: string, newStatus: string) => {
    const current = items.find(item => item.id === itemId);
    if (!current || stagingPending) return;
    if (inventoryStatus(newStatus) && dropdownOptions.some(opt => opt.type === "status" && inventoryStatus(opt.value) && !opt.isActive)
        && !statusOptions.some(opt => inventoryStatus(opt.value))) {
      toast({ title: "Inventory status is disabled in Projects settings.", variant: "destructive" });
      return;
    }
    if (inventoryStatus(newStatus) && mustUnstage(current)) {
      toast({ title: unstageFirst, variant: "destructive" });
      return;
    }
    const isNAStatus = NA_STATUSES.includes(newStatus.toLowerCase());
    const updates: Record<string, any> = { lastUpdatedStatus1: newStatus };
    if (newStatus.toLowerCase() === "couriered" &&
        items.find(item => item.id === itemId)?.lastUpdatedStatus1?.toLowerCase() !== "couriered") {
      updates.pickupLocation1 = "On-Site";
    }
    if (isNAStatus) {
      updates.inBinReady = "N/A";
      if (newStatus.toLowerCase() === "returned") {
        updates.installed = "No";
        updates.testedProvisioned = "No";
      }
    } else if (newStatus.toLowerCase() === "van") {
      updates.inBinReady = "Taken";
    } else if (NA_STATUSES.includes((current.lastUpdatedStatus1 || "").toLowerCase())) {
      updates.inBinReady = "No";
    }
    updateItemMutation.mutate({ itemId, updates, expectedStage: stageSnapshot(current) });
  };

  const updateReadyStatus = (item: Item, newStatus: string) => {
    const updates: Record<string, any> = { inBinReady: newStatus };
    if (newStatus === "Taken") {
      updates.lastUpdatedStatus1 = "Van";
    }
    updateItemMutation.mutate({ itemId: item.id, updates, expectedStage: stageSnapshot(item) });
  };

  const updateItemName = (itemId: string, itemName: string) => {
    updateItemMutation.mutate({ itemId, updates: { itemName: itemName.trim() } });
  };

  const renderItemMenu = (item: Item) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" iconOnly="always" tone="muted"
          aria-label={`Actions for ${item.itemName || "item"}`} data-testid={`button-item-menu-${item.id}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={() => {
        const pending = pendingDrawer.current;
        if (pending?.id !== item.id) return;
        pendingDrawer.current = null;
        // Let Radix return focus to the row action before the drawer remembers its opener.
        queueMicrotask(() => onItemClick(pending.id, pending.readOnly));
      }}>
        <DropdownMenuItem onSelect={() => { pendingDrawer.current = { id: item.id, readOnly: true }; }}>
          <Info /> View Details
        </DropdownMenuItem>
        {canEdit && (
          <DropdownMenuItem onSelect={() => { pendingDrawer.current = { id: item.id, readOnly: false }; }} data-testid={`menu-edit-${item.id}`}>
            <Pencil /> Edit item
          </DropdownMenuItem>
        )}
        {isEditMode && canStageItem(item) && item.inBinReady !== "Taken" && (
          <DropdownMenuItem disabled={stagingPending || updateItemMutation.isPending} onSelect={() => updateReadyStatus(item, "Taken")}
            data-testid={`menu-ready-${item.id}-taken`}>
            <Truck /> Mark taken
          </DropdownMenuItem>
        )}
        {isEditMode && (
          <DropdownMenuItem onSelect={() => duplicateItemMutation.mutate(item.id)} data-testid={`button-duplicate-${item.id}`}>
            <Copy /> Duplicate
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (!isEditMode || !canEdit) {
    // One set of actions at all sizes. Narrow containers put model below the
    // name, and required / ordered and pickup below status.
    return (
      <div className="@container">
        <Table layout="embedded" density="compact" className="block table-fixed @2xl:table">
          <TableHeader className="hidden @2xl:table-header-group">
            <TableRow>
              <TableHead className="pl-3">Item</TableHead>
              <TableHead className="w-1/6">Model</TableHead>
              <TableHead className="w-14 text-center" title="Required">Req.</TableHead>
              <TableHead className="w-16 px-1 text-center">Ordered</TableHead>
              <TableHead className="w-24">Pickup</TableHead>
              <TableHead className="w-28 text-center">Status</TableHead>
              <TableHead className="w-20 text-right">Labor</TableHead>
              <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="block @2xl:table-row-group">
            {items.map(item => {
              const status = lineStatus(item);
              const name = item.itemName || "Unnamed item";
              const brand = item.brand?.trim();
              const fullName = brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
              const model = item.modelPartSku || "—";
              const ordered = item.qtyOrdered ?? 0;
              const required = item.qtyRequired ?? 0;
              const pickup = item.pickupLocation1 || "—";
              const tracking = getTrackingIndicator(item.id, item.lastUpdatedStatus1);
              return (
                <TableRow key={item.id} data-testid={`row-item-${item.id}`}
                  className={cn("grid grid-cols-[minmax(0,1fr)_minmax(0,32%)_auto_auto] items-center gap-1 py-2 pl-3 pr-1 @2xl:table-row @2xl:[&>td]:py-0.5",
                    item.lastUpdatedStatus1?.trim().toLowerCase() === "returned" && "opacity-60")}>
                  <TableCell className="min-w-0 p-0 @2xl:pl-3 @2xl:pr-2">
                    <Button surface="line" type="button" data-testid={`button-view-${item.id}`}
                      aria-label={`View details for ${fullName}`} title={fullName} onClick={() => onItemClick(item.id, true)}>
                      <span className="line-clamp-2 text-small font-medium [overflow-wrap:anywhere]" data-testid={`text-item-name-${item.id}`}>
                        {fullName !== name && <span className="hidden @2xl:inline">{brand} </span>}{name}
                      </span>
                      <span className="block truncate text-label text-ink-muted @2xl:hidden"
                        data-testid={`text-model-${item.id}`}>{model}</span>
                    </Button>
                  </TableCell>
                  <TableCell className="hidden truncate text-ink-muted @2xl:table-cell" title={model}
                    data-testid={`text-model-${item.id}`}>{model}</TableCell>
                  <TableCell className="hidden text-center tabular-nums @2xl:table-cell" data-testid={`text-qty-required-${item.id}`}>{required}</TableCell>
                  <TableCell className="hidden text-center tabular-nums @2xl:table-cell" data-testid={`text-qty-ordered-${item.id}`}>{ordered}</TableCell>
                  <TableCell className="hidden truncate @2xl:table-cell" title={pickup} data-testid={`text-pickup-${item.id}`}>{pickup}</TableCell>
                  <TableCell className="min-w-0 p-0 text-center text-label">
                    <span className={cn("flex items-center justify-center gap-1", status.color)}
                      data-testid={`text-status-${item.id}`} title={`Delivery: ${equipmentStatusLabel(item.lastUpdatedStatus1) || "—"} · Staged: ${item.inBinReady || "—"} · Installed: ${item.installed || "—"}`}>
                      {tracking ?? <status.Icon className="size-3 shrink-0" aria-hidden />}
                      <span className="line-clamp-2 [overflow-wrap:anywhere]">{status.label}</span>
                    </span>
                    <span className={cn("block truncate tabular-nums @2xl:hidden", status.color === "text-warn" ? "text-warn" : "text-ink-muted")}>
                      <QuantitySummary item={item} />
                    </span>
                  </TableCell>
                  <TableCell className="min-w-12 p-0 text-right @2xl:px-2"><LaborLine items={[item]} product planned={planned} /></TableCell>
                  <TableCell className="p-0">
                    {renderItemMenu(item)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  }

  const renderCompactSummary = (item: Item) => {
    const status = lineStatus(item);
    const model = item.modelPartSku || "—";
    const name = item.itemName || "Unnamed item";
    const labor = planned ? plannedLaborSummary([item]) : laborSummary([item]);
    const hasHours = laborQuantity(item, planned) > 0 && labor.totalHours !== null;
    return (
      <Button type="button" surface="line" aria-expanded={false} onClick={() => onExpandItem?.(item.id)}
        title={name} data-testid={`button-expand-item-${item.id}`}>
        <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-0.5">
          <span className="line-clamp-2 text-small font-medium [overflow-wrap:anywhere]">{name}</span>
          <span className={cn("flex min-w-0 max-w-24 items-center justify-end gap-1 text-label", status.color)}>
            {getTrackingIndicator(item.id, item.lastUpdatedStatus1) ?? <status.Icon className="size-3.5 shrink-0" />}
            <span className="truncate" data-testid={`text-status-${item.id}`}>{status.label}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1 text-label text-ink-muted">
            <span title={model} className="truncate" data-testid={`text-model-${item.id}`}>{model}</span>
            {hasHours && <span className="shrink-0 tabular-nums">· {hours(labor.totalHours)}{labor.missingItems > 0 && "*"}</span>}
          </span>
          <span className="max-w-24 truncate text-right text-label tabular-nums text-ink-muted">
            <QuantitySummary item={item} />
          </span>
        </span>
      </Button>
    );
  };

  const renderName = (item: Item) => (
    <label className={editor}>
      {/* The scaled native editor is absolutely positioned. Reserve just the
          displayed lines in the table and a consistent two-line slot on phones. */}
      <span aria-hidden className="invisible hidden px-2 text-control font-medium leading-tight [overflow-wrap:anywhere] @3xl:line-clamp-2">
        {item.itemName || "—"}
      </span>
      <Textarea variant="inline-editor" key={item.itemName}
        data-native-editor="material-name"
        rows={2}
        enterKeyHint="done"
        defaultValue={item.itemName || ""}
        className="project-item-field resize-none"
        onClick={(e) => e.stopPropagation()}
        onBlur={(e) => {
          const newValue = e.target.value.replace(/[\r\n]+/g, " ").trim();
          e.currentTarget.value = newValue;
          if (newValue !== (item.itemName || "")) {
            updateItemName(item.id, newValue);
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            e.currentTarget.value = item.itemName || "";
            e.currentTarget.blur();
          }
        }}
        aria-label={`Item name for ${item.itemName || "unnamed item"}`}
        data-testid={`input-item-name-${item.id}`}
      />
    </label>
  );

  const renderQuantity = (item: Item, label: "Required" | "Ordered") => {
    const field = label === "Required" ? "qtyRequired" : "qtyOrdered";
    const quantity = item[field] ?? 0;
    return (
      <span className={`${compactField} w-full`}>
        <Input variant="inline-editor"
          data-native-editor="material-quantity"
          key={quantity}
          type="number"
          inputMode="numeric"
          min="0"
          max="2147483647"
          defaultValue={quantity}
          aria-label={label}
          className="project-item-field tabular-nums text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          onClick={e => e.stopPropagation()}
          onFocus={e => e.currentTarget.select()}
          onBlur={({ currentTarget: input }) => {
            const value = input.valueAsNumber;
            if (!input.validity.valid || !Number.isInteger(value)) {
              input.value = String(quantity);
              return;
            }
            input.value = String(value);
            if (value !== quantity) updateItemMutation.mutate({ itemId: item.id, updates: { [field]: value } });
          }}
          onKeyDown={e => {
            if (e.key === "Escape") e.currentTarget.value = String(quantity);
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          data-testid={`input-qty-${label.toLowerCase()}-${item.id}`}
        />
      </span>
    );
  };

  const renderCheckbox = (item: Item) => (
    <Checkbox
      checked={selectedItems.has(item.id)}
      onCheckedChange={() => onToggleSelect?.(item.id)}
      density="compact" className="relative after:absolute after:-inset-2.5"
      aria-label={`Select ${item.itemName || "item"}`}
      data-testid={`checkbox-item-${item.id}`}
    />
  );

  const renderStage = (item: Item, mobile: boolean) => {
    const testId = `${mobile ? "button-ready-toggle" : "button-toggle-ready"}-${item.id}`;
    if (!canStageItem(item)) {
      return <span data-testid={testId} className="self-center text-center text-label text-ink-muted">N/A</span>;
    }
    const staged = item.inBinReady === "Yes";
    const taken = item.inBinReady === "Taken";
    const Icon = staged ? PackageCheck : taken ? Truck : PackagePlus;
    const hint = inventoryHint(item);
    return (
      <Button type="button" variant={staged || taken ? "outline" : "secondary"} size="sm" inset="flush"
        className="w-full min-w-0" data-testid={testId} aria-pressed={staged}
        aria-label={`${staged ? "Unstage" : taken ? "Clear taken status for" : "Stage in Locker:"} ${item.itemName || "item"}`}
        aria-description={hint || undefined} title={hint || undefined}
        disabled={stagingPending || updateItemMutation.isPending}
        onClick={() => staged || taken ? updateReadyStatus(item, "No") : onStageItems?.([item])}>
        <span className={cn("inline-flex min-w-0 items-center gap-1 text-label", staged && "text-ok")}>
          <Icon aria-hidden /> {staged ? "Staged" : taken ? "Taken" : "Stage"}
        </span>
      </Button>
    );
  };

  const renderInstalled = (item: Item, mobile: boolean) => {
    const installed = item.installed === "Yes";
    const Icon = installed ? CheckCircle2 : Circle;
    return (
      <Button type="button" variant={mobile ? "outline" : "ghost"} size="sm" inset="tight"
        iconOnly={mobile ? undefined : "always"} aria-pressed={installed}
        aria-label={`Installation status, ${item.installed || "unknown"}`}
        data-testid={`button-toggle-installed-${item.id}`}
        onClick={() => updateInstalledStatus(item.id, installed ? "No" : "Yes")}>
        <span className={cn("inline-flex min-w-0 items-center gap-1 text-label", installed ? "text-ok" : "text-ink-muted")}>
          <Icon aria-hidden />{mobile && "Installed"}
        </span>
      </Button>
    );
  };

  const renderDesktopStatus = (item: Item) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="ghost" inset="flush" className="w-full min-w-0"
          disabled={stagingPending || updateItemMutation.isPending}
          aria-label={`Order status for ${item.itemName || "item"}: ${orderLabel(item)}`}
          data-testid={`button-status-${item.id}`}>
          {getStatusBadge(item)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {statusOptions.map((opt) => (
          <DropdownMenuItem
            key={opt.id}
            disabled={inventoryStatus(opt.value) && mustUnstage(item)}
            onClick={() => updateStatus(item.id, opt.value)}
            data-testid={`menu-status-${item.id}-${opt.value}`}
          >
            {inventoryStatus(opt.value) ? inventoryChoice(!!features?.inventory_app, mustUnstage(item)) : equipmentStatusLabel(opt.value)}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem
          onClick={() => updateStatus(item.id, "")}
          tone="muted"
          data-testid={`menu-status-${item.id}-clear`}
        >
          Clear
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="px-2 py-1.5">
          <Input
            placeholder="Custom status..."
            density="compact"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                const value = e.currentTarget.value.trim();
                if (value) {
                  updateStatus(item.id, value);
                  e.currentTarget.value = '';
                }
              }
            }}
            aria-label={`Custom status for ${item.itemName || "item"}`}
            data-testid={`input-custom-status-desktop-${item.id}`}
          />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const rowClass = (item: Item) => cn(
    "scroll-mt-28 scroll-mb-24",
    selectedItems.has(item.id) && "bg-brand-soft/60 shadow-[inset_2px_0_0_var(--color-brand)]",
    item.lastUpdatedStatus1?.trim().toLowerCase() === "returned" && "opacity-60",
  );
  const pickerRow = mobilePicker && items.find(item => item.id === mobilePicker.itemId);
  const blockInventory = !!pickerRow && mustUnstage(pickerRow);

  // Fit the editor to its actual pane. An iPad with both sidebars showing has
  // much less space for a table than the same screen with the sidebar closed.
  return (
    <div className="@container">
      <div className="divide-y divide-line @3xl:hidden">
        {items.map(item => {
          const expanded = editLayout === "all" || expandedItemId === item.id;
          const model = item.modelPartSku || "—";
          const name = item.itemName || "Unnamed item";
          return (
            <div key={item.id} className={rowClass(item)} data-testid={`row-item-${item.id}`}>
              <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center py-1">
                <div className="grid place-items-center">{renderCheckbox(item)}</div>
                {!expanded ? renderCompactSummary(item) : (
                  <div className="min-w-0">
                    {renderName(item)}
                    <div className="flex min-w-0 items-center gap-1 pl-1.5 text-label text-ink-muted">
                      <span title={model} className="truncate" data-testid={`text-model-${item.id}`}>{model}</span>
                      <span aria-hidden>·</span>
                      <LaborLine items={[item]} product planned={planned} />
                      {renderInventoryHint(item)}
                      {editLayout === "quick" && (
                        <Button type="button" variant="ghost" tone="brand" size="inline" className="ml-auto shrink-0"
                          aria-expanded={true} aria-label={`Collapse ${name}`} onClick={() => onExpandItem?.(null)}
                          data-testid={`button-expand-item-${item.id}`}>
                          <span className="inline-flex items-center gap-1 text-label"><span className="hidden @xs:inline">Close</span><ChevronUp /></span>
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                <div className="grid place-items-center">{renderItemMenu(item)}</div>
              </div>

              {expanded && (
                <div className="pt-results-enter px-2 pb-2 @max-[16rem]:px-1 @xs:px-3">
                  <div className="grid grid-cols-3 gap-2 text-center text-label">
                    {(["Required", "Ordered", "Pickup"] as const).map(label => (
                      <div key={label} className="min-w-0">
                        <span className="mb-1 block text-ink-muted">{label}</span>
                        {label === "Pickup" ? renderPickupLocation(item, "mobile") : renderQuantity(item, label)}
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1 @max-[16rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_max-content] @xs:gap-2">
                    {renderStage(item, true)}
                    <Button type="button" size="sm" variant="ghost" inset="flush" className="min-w-0"
                      disabled={stagingPending || updateItemMutation.isPending}
                      aria-haspopup="dialog" aria-expanded={mobilePicker?.itemId === item.id}
                      aria-label={`Order status for ${name}: ${orderLabel(item)}`}
                      data-testid={`button-status-${item.id}`}
                      onClick={() => setMobilePicker({ type: "status", itemId: item.id, currentValue: item.lastUpdatedStatus1 })}>
                      {getStatusBadge(item)}
                    </Button>
                    {renderInstalled(item, true)}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Table layout="embedded" density="compact" className="hidden table-fixed @3xl:table">
        <TableHeader>
          <TableRow className="[&>th]:px-1 [&>th]:text-center">
            <TableHead className="w-9">
              <div className="grid place-items-center">
                <Checkbox
                  density="compact"
                  aria-label="Select all items in this system"
                  checked={items.length > 0 && items.every(item => selectedItems.has(item.id))
                    ? true : items.some(item => selectedItems.has(item.id)) ? "indeterminate" : false}
                  onCheckedChange={checked => {
                    if (onBatchSelect) onBatchSelect(items.map(item => item.id), checked);
                    else items.filter(item => selectedItems.has(item.id) !== checked).forEach(item => onToggleSelect?.(item.id));
                  }}
                  data-testid="checkbox-select-all"
                />
              </div>
            </TableHead>
            <TableHead><span className="block text-left">Item / Model</span></TableHead>
            <TableHead className="w-16 @4xl:w-18">Required</TableHead>
            <TableHead className="w-16 @4xl:w-18">Ordered</TableHead>
            <TableHead className="w-26">Pickup</TableHead>
            <TableHead className="w-28">Order status</TableHead>
            <TableHead className="w-22 @4xl:w-24">Staging</TableHead>
            <TableHead className="w-16">Installed</TableHead>
            <TableHead className="w-16 @4xl:w-18">Labor</TableHead>
            <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map(item => (
            <TableRow key={item.id} data-testid={`row-item-${item.id}`}
              className={cn("[&>td]:px-1 [&>td]:py-0.5 [&>td]:text-center", rowClass(item))}>
              <TableCell><div className="grid place-items-center">{renderCheckbox(item)}</div></TableCell>
              <TableCell>
                {renderName(item)}
                <span className="flex min-w-0 gap-1 pl-1.5 text-left text-label text-ink-muted">
                  <span className="truncate" title={item.modelPartSku || ""} data-testid={`text-model-${item.id}`}>{item.modelPartSku || "—"}</span>
                  {renderInventoryHint(item)}
                </span>
              </TableCell>
              <TableCell>{renderQuantity(item, "Required")}</TableCell>
              <TableCell>{renderQuantity(item, "Ordered")}</TableCell>
              <TableCell>{renderPickupLocation(item, "desktop")}</TableCell>
              <TableCell>{renderDesktopStatus(item)}</TableCell>
              <TableCell>{renderStage(item, false)}</TableCell>
              <TableCell>{renderInstalled(item, false)}</TableCell>
              <TableCell><LaborLine items={[item]} product planned={planned} /></TableCell>
              <TableCell>{renderItemMenu(item)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {mobilePicker?.type === "status" && (
        <MobilePicker
          open={true}
          onOpenChange={(open) => !open && setMobilePicker(null)}
          title="Status"
          value={mobilePicker.currentValue}
          options={[
            ...statusOptions.map((opt) => ({
              label: inventoryStatus(opt.value) ? inventoryChoice(!!features?.inventory_app, blockInventory) : equipmentStatusLabel(opt.value),
              disabled: inventoryStatus(opt.value) && blockInventory,
              value: opt.value,
            })),
            { label: "Clear", value: "", className: "text-muted-foreground" },
          ]}
          onSelect={(value) => {
            updateStatus(mobilePicker!.itemId, value);
          }}
        />
      )}

    </div>
  );
}
