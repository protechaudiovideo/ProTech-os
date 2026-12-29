import { cn } from "@/lib/utils";
import { ChoiceField } from '@/components/ui/choice-field';
import { LaborLine } from "./project-labor";
import { equipmentStatusLabel, isClientSupplied } from "@shared/projects/equipment-status";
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
import { MoreHorizontal, ChevronDown, Info, CheckCircle2, XCircle, Clock3, Package, Pencil, Truck, Copy, AlertCircle } from "lucide-react";
import type { Item } from "@shared/schema/projects";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { COLOR_CSS_MAP } from "@/pages/projects-app/lib/status-colors";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { MobilePicker } from "@/pages/projects-app/components/mobile-picker";

// Give display values and native editors the same space. The wrapper clips
// only the unscaled layout box. Its inset focus ring stays visible.
// Preserve the full touch area, with a compact 25px background around each value.
const compactField = "relative block h-[35px] min-w-0 overflow-clip before:absolute before:inset-x-0 before:inset-y-[5px] before:rounded-md before:bg-muted/80 focus-within:before:ring-1 focus-within:before:ring-inset focus-within:before:ring-primary";
// The three mobile material editors are fitted to the read-only 35px row. See projects-app.css.
const itemField = "project-item-field px-1 font-medium tabular-nums text-center";
const itemValue = "block h-[35px] truncate text-sm font-medium leading-[35px] tabular-nums";
const editor = "relative block h-[35px] min-w-0 overflow-clip rounded-lg bg-muted/80 focus-within:ring-1 focus-within:ring-inset focus-within:ring-primary";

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
  selectedItems?: Set<string>;
  onToggleSelect?: (itemId: string) => void;
  onBatchSelect?: (itemIds: string[], selected: boolean) => void;
  packageMatches?: Map<string, PackageMatch>;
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
  if (item.inBinReady === "Yes") return { label: "Staged", Icon: Package, color: "text-brand" };
  if (item.inBinReady === "Taken") return { label: "Taken", Icon: Truck, color: "text-brand" };
  if (isClientSupplied(status, item.whoSuppliesItem)) {
    return { label: "Client supplied", Icon: Package, color: "text-ink-muted" };
  }
  if (!label || label.toLowerCase() === "not ordered") {
    if ((item.qtyOrdered ?? 0) + (item.qtyFromLocker ?? 0) < (item.qtyRequired ?? 0)) {
      return { label: "To order", Icon: Clock3, color: "text-warn" };
    }
    if (!label) return { label: "Unstaged", Icon: Package, color: "text-ink-muted" };
  }
  return { label, Icon: Truck, color: "text-brand" };
}

export function MaterialsTable({ canEdit, items: allItems, planned = false, onItemClick, projectId, isEditMode = false, selectedItems = new Set(), onToggleSelect, onBatchSelect, packageMatches }: MaterialsTableProps) {
  // PRO-303 option F: never render dropped rows (qty 0, never ordered),
  // on desktop or mobile, even if a caller passes them in.
  const items = allItems.filter((item) => !isDroppedItem(item));
  const { toast } = useToast();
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
    dropdownOptions.filter(opt => opt.type === "status"),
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
      <span data-kit-off="" className={`${compactField} w-full max-w-24`}>
        <span aria-hidden className={`${itemValue} relative px-3.5`}>{item.pickupLocation1 || "Not set"}</span>
        <ChevronDown aria-hidden className="absolute right-0.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
        {select}
      </span>
    ) : select;
  };

  const updateItemMutation = useMutation({
    mutationFn: async ({ itemId, updates }: { itemId: string; updates: Partial<Item> }) => {
      return apiRequest("PATCH", `/api/items/${itemId}`, updates);
    },
    onMutate: async ({ itemId, updates }) => {
      await queryClient.cancelQueries({ queryKey: ["/api/projects", projectId, "items"] });
      const previousItems = queryClient.getQueryData<Item[]>(["/api/projects", projectId, "items"]);
      queryClient.setQueryData<Item[]>(["/api/projects", projectId, "items"], (old) =>
        old?.map((item) => item.id === itemId ? { ...item, ...updates } : item)
      );
      return { previousItems };
    },
    onError: (_err, _vars, context) => {
      if (context?.previousItems) {
        queryClient.setQueryData(["/api/projects", projectId, "items"], context.previousItems);
      }
      toast({
        title: "Error",
        description: "Failed to update item",
        variant: "destructive",
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects"], exact: true });
    },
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

  const getReadyStatusBadge = (status: string | null) => {
    const [tone, label]: [StatusTone, string] = status === "Yes" ? ["ok", "Staged"]
      : status === "Taken" ? ["info", "Taken"]
      : status === "N/A" ? ["neutral", "N/A"]
      : ["danger", "Unstaged"];
    return <StatusBadge dot={false} tone={tone} className="w-[72px] justify-center">{label}</StatusBadge>;
  };

  const getInstalledBadge = (status: string | null) => {
    switch (status) {
      case "Yes":
        return <CheckCircle2 className="h-3.5 w-3.5 text-ok" />;
      case "No":
        return <XCircle className="h-3.5 w-3.5 text-muted-foreground" />;
      default:
        return <span className="text-xs text-muted-foreground">-</span>;
    }
  };

  const getStatusBadge = (status: string | null, trackingIcon?: React.ReactNode) => {
    // Match exception statuses before "order", so a backorder cannot look like a normal shipment.
    const label = !status || status === "- -" ? "-" : equipmentStatusLabel(status);
    const value = status?.trim().toLowerCase() ?? "";
    const tone: StatusTone =
      !value || value === "-" || value === "not ordered" || value === "client supplied" ? "neutral" :
      /backorder|back order|delay|issue|returned|cancel/.test(value) ? "danger" :
      /out for delivery|transit|ship/.test(value) ? "info" :
      /deliver|receiv|arrived|on-?site|locker|stock/.test(value) ? "ok" :
      /pick|ready|order|pending|hold/.test(value) ? "warn" : "neutral";
    // Preserve the user's configured status swatch, even for statuses outside the default list.
    const color = statusColorMap.get(value);
    const swatch = color ? COLOR_CSS_MAP[color] : undefined;
    return (
      <StatusBadge dot={false} tone={tone} title={label}
        className={cn("w-[112px] justify-center truncate", swatch?.bg, swatch?.text)}>
        {trackingIcon}<span className="truncate">{label}</span>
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
    } else {
      const currentItem = items.find(i => i.id === itemId);
      if (currentItem && NA_STATUSES.includes((currentItem.lastUpdatedStatus1 || "").toLowerCase())) {
        updates.inBinReady = "No";
      }
    }
    updateItemMutation.mutate({ itemId, updates });
  };

  const updateReadyStatus = (itemId: string, newStatus: string) => {
    const updates: Record<string, any> = { inBinReady: newStatus };
    if (newStatus === "Taken") {
      updates.lastUpdatedStatus1 = "Van";
    }
    updateItemMutation.mutate({ itemId, updates });
  };

  const updateQtyOrdered = (itemId: string, qtyOrdered: number) => {
    updateItemMutation.mutate({ itemId, updates: { qtyOrdered } });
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
        {isEditMode && (
          <DropdownMenuItem onSelect={() => duplicateItemMutation.mutate(item.id)} data-testid={`button-duplicate-${item.id}`}>
            <Copy /> Duplicate
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (!isEditMode) {
    // One set of actions at all sizes. Narrow containers put model below the
    // name, and ordered / required and pickup below status.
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
                    <span className={cn("block truncate tabular-nums @2xl:hidden", status.color === "text-warn" ? "text-warn" : "text-ink-muted")} title={`${ordered} of ${required} ordered · ${pickup}`}>
                      <span className="sr-only">Ordered </span><span data-testid={`text-qty-ordered-${item.id}`}>{ordered}</span>/<span className="sr-only">Required </span><span data-testid={`text-qty-required-${item.id}`}>{required}</span>
                      {" · "}<span className="sr-only">Pickup </span><span data-testid={`text-pickup-${item.id}`}>{pickup}</span>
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

  return (
    <div>
      {/* Mobile card layout */}
      <div className="md:hidden divide-y divide-border/60">
        {items.map((item) => {
          const isSelected = selectedItems.has(item.id);
          const isReturned = item.lastUpdatedStatus1?.trim().toLowerCase() === "returned";
          const canStage = !NA_STATUSES.includes((item.lastUpdatedStatus1 || "").toLowerCase());
          const readyBadge = getReadyStatusBadge(canStage ? item.inBinReady : "N/A");
          const orderBadge = getStatusBadge(item.lastUpdatedStatus1, getTrackingIndicator(item.id, item.lastUpdatedStatus1));
          const installedClass = "flex items-center gap-1";
          const installedBadge = <>
            {getInstalledBadge(item.installed)}
            <span className="text-xs text-muted-foreground">Installed</span>
          </>;
          return (
            <div
              key={item.id}
              className={`transition-colors last:rounded-b-xl ${isReturned ? "opacity-60" : ""} ${
                isSelected
                  ? 'bg-primary/5'
                  : ''
              }`}
              data-testid={`row-item-${item.id}`}
            >
              {/* Item name and duplicate action */}
              <div className="flex min-h-10 items-center justify-between gap-2 px-3 pt-1">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <div className="flex">
                    <Checkbox
                      checked={isSelected}
                      onCheckedChange={() => onToggleSelect?.(item.id)}
                      onClick={(e) => e.stopPropagation()}
                      density="compact" className="relative after:absolute after:-inset-3"
                      aria-label={`Select ${item.itemName || "item"}`}
                      data-testid={`checkbox-item-${item.id}`}
                    />
                  </div>
                  <label className={`${editor} flex-1`}>
                    <Textarea variant="inline-editor"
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
                </div>
                <div className={`flex items-center gap-1 shrink-0`}>
                  <Button
                    variant="ghost"
                    size="icon"
                    tone="muted"
                    aria-label={`Duplicate ${item.itemName || "item"}`}
                    onClick={(e) => { e.stopPropagation(); duplicateItemMutation.mutate(item.id); }}
                    data-testid={`button-duplicate-mobile-${item.id}`}
                  >
                    <Copy className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Details section */}
              <div className="px-3 pt-1 pb-0.5">
                {/* Quantities row */}
                <div className="grid grid-cols-3 gap-1 text-center text-label">
                  {(["Required", "Ordered"] as const).map(label => {
                    const field = label === "Required" ? "qtyRequired" : "qtyOrdered";
                    const quantity = item[field] ?? 0;
                    return (
                      <div key={field} className="flex min-w-0 flex-col items-center">
                        <span className="text-muted-foreground">{label}</span>
                        <span className={`${compactField} w-12 max-w-full`}>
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
                      </div>
                    );
                  })}
                  <div className="flex min-w-0 flex-col items-center">
                    <span className="text-muted-foreground">Pickup</span>
                    {renderPickupLocation(item, "mobile")}
                  </div>
                </div>

                {/* Status & Actions row - grid for consistent column alignment */}
                <div className="grid min-h-[34px] grid-cols-[auto_1fr_auto] items-center gap-2">
                  {/* Only editable statuses should be in the tab order. */}
                  {canStage ? (
                    <Button surface="cell" type="button" data-testid={`button-ready-toggle-${item.id}`}
                      onClick={() => {
                        const current = item.inBinReady || "No";
                        const next = current === "No" ? "Yes" : current === "Yes" ? "Taken" : "No";
                        updateReadyStatus(item.id, next);
                      }}>
                      {readyBadge}
                    </Button>
                  ) : <div data-testid={`button-ready-toggle-${item.id}`}>{readyBadge}</div>}
                  <div className="flex items-center justify-center min-w-0">
                    <Button surface="status" type="button" className="flex gap-1"
                      aria-haspopup="dialog" aria-expanded={mobilePicker?.itemId === item.id}
                      data-testid={`button-status-${item.id}`}
                      onClick={() => setMobilePicker({ type: "status", itemId: item.id, currentValue: item.lastUpdatedStatus1 })}>
                      {orderBadge}
                    </Button>
                  </div>
                  <Button surface="status" type="button" className={installedClass} aria-pressed={item.installed === "Yes"}
                    data-testid={`button-toggle-installed-${item.id}`}
                    onClick={() => updateInstalledStatus(item.id, item.installed === "Yes" ? "No" : "Yes")}>
                    {installedBadge}
                  </Button>
                </div>
                <LaborLine items={[item]} product planned={planned} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop table layout */}
      <div className="hidden md:block overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={items.every(item => selectedItems.has(item.id)) && items.length > 0}
                  onCheckedChange={() => {
                    const allSelected = items.every(item => selectedItems.has(item.id));
                    const itemIds = items.map(item => item.id);
                    if (onBatchSelect) {
                      onBatchSelect(itemIds, !allSelected);
                    } else {
                      itemIds.forEach(id => onToggleSelect?.(id));
                    }
                  }}
                  data-testid="checkbox-select-all"
                />
              </TableHead>
              <TableHead className="min-w-[220px]">Item Name</TableHead>
              <TableHead className="min-w-[108px]">Model / Part #</TableHead>
              <TableHead className="w-20 text-right">Labor</TableHead>
              <TableHead className="w-20 text-right">Required</TableHead>
              <TableHead className="w-20 text-right">Ordered</TableHead>
              <TableHead className="w-28">Pickup Status</TableHead>
              <TableHead className="w-32">Item Status</TableHead>
              <TableHead className="min-w-32">Pickup Location</TableHead>
              <TableHead className="w-16 text-center">Installed</TableHead>
              <TableHead className="w-10"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const isReturned = item.lastUpdatedStatus1?.trim().toLowerCase() === "returned";
              return (
              <TableRow
                key={item.id}
                className={`hover-elevate ${isReturned ? "opacity-60" : ""}`}
                data-testid={`row-item-${item.id}`}
              >
                <TableCell onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={selectedItems.has(item.id)}
                    onCheckedChange={() => onToggleSelect?.(item.id)}
                    data-testid={`checkbox-item-${item.id}`}
                  />
                </TableCell>
                <TableCell className="font-medium">
                  <Input
                    key={`name-${item.itemName || ""}`}
                    defaultValue={item.itemName || ""}
                    density="compact" className="min-w-[220px]"
                    onBlur={(e) => {
                      const newValue = e.target.value.trim();
                      if (newValue !== (item.itemName || "")) {
                        updateItemName(item.id, newValue);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.currentTarget.value = item.itemName || "";
                        e.currentTarget.blur();
                      }
                    }}
                    aria-label={`Item name for ${item.itemName || "unnamed item"}`}
                    data-testid={`input-item-name-${item.id}`}
                  />
                </TableCell>
                <TableCell>
                  <span className="block max-w-[12rem] truncate text-muted-foreground text-xs" title={item.modelPartSku || ""} data-testid={`text-model-${item.id}`}>
                    {item.modelPartSku || ""}
                  </span>
                </TableCell>
                <TableCell><LaborLine items={[item]} product planned={planned} /></TableCell>
                <TableCell className="text-right tabular-nums">{item.qtyRequired || 0}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <Input
                    type="number"
                    min="0"
                    key={`qty-${item.qtyOrdered || 0}`}
                    defaultValue={item.qtyOrdered || 0}
                    density="compact" className="w-16 ml-auto text-right tabular-nums"
                    onBlur={(e) => {
                      const newValue = Math.max(0, parseInt(e.target.value, 10) || 0);
                      e.target.value = String(newValue);
                      if (newValue !== (item.qtyOrdered || 0)) {
                        updateQtyOrdered(item.id, newValue);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.currentTarget.value = String(item.qtyOrdered || 0);
                        e.currentTarget.blur();
                      }
                    }}
                    aria-label={`Quantity ordered for ${item.itemName || "unnamed item"}`}
                    data-testid={`input-qty-ordered-${item.id}`}
                  />
                </TableCell>
                <TableCell onClick={(e) => e.stopPropagation()}>
                  {NA_STATUSES.includes((item.lastUpdatedStatus1 || "").toLowerCase()) ? (
                    <span data-testid={`button-toggle-ready-${item.id}`}>
                      {getReadyStatusBadge("N/A")}
                    </span>
                  ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button surface="cell" type="button"
                        data-testid={`button-toggle-ready-${item.id}`}
                      >
                        {getReadyStatusBadge(item.inBinReady)}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem
                        onClick={() => updateReadyStatus(item.id, "No")}
                        data-testid={`menu-ready-${item.id}-not-ready`}
                      >
                        <XCircle className="h-4 w-4 mr-2 text-red-500" />
                        Unstaged
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => updateReadyStatus(item.id, "Yes")}
                        data-testid={`menu-ready-${item.id}-ready`}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-2 text-green-500" />
                        Staged
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => updateReadyStatus(item.id, "Taken")}
                        data-testid={`menu-ready-${item.id}-taken`}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-2 text-purple-500" />
                        Taken
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  )}
                </TableCell>

                <TableCell onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center gap-1.5">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button surface="cell" type="button"
                          data-testid={`button-status-${item.id}`}
                        >
                          {getStatusBadge(item.lastUpdatedStatus1, getTrackingIndicator(item.id, item.lastUpdatedStatus1))}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        {statusOptions.map((opt) => (
                          <DropdownMenuItem
                            key={opt.id}
                            onClick={() => updateStatus(item.id, opt.value)}
                            data-testid={`menu-status-${item.id}-${opt.value}`}
                          >
                            {equipmentStatusLabel(opt.value)}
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
                  </div>
                </TableCell>
                <TableCell onClick={event => event.stopPropagation()}>
                  {renderPickupLocation(item, "desktop")}
                </TableCell>
                <TableCell className="text-center" onClick={(e) => e.stopPropagation()}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button surface="cell" type="button"
                        aria-label={`Installation status, ${item.installed || "unknown"}`}
                        data-testid={`button-toggle-installed-${item.id}`}
                      >
                        {getInstalledBadge(item.installed)}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => updateInstalledStatus(item.id, "No")}
                        data-testid={`menu-installed-${item.id}-no`}
                      >
                        <XCircle className="h-4 w-4 mr-2 text-red-500" />
                        Not Installed
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => updateInstalledStatus(item.id, "Yes")}
                        data-testid={`menu-installed-${item.id}-yes`}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-2 text-green-500" />
                        Installed
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
                <TableCell className="px-1" onClick={(e) => e.stopPropagation()}>
                  {renderItemMenu(item)}
                </TableCell>
              </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {mobilePicker?.type === "status" && (
        <MobilePicker
          open={true}
          onOpenChange={(open) => !open && setMobilePicker(null)}
          title="Status"
          value={mobilePicker.currentValue}
          options={[
            ...statusOptions.map((opt) => ({
              label: equipmentStatusLabel(opt.value),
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
