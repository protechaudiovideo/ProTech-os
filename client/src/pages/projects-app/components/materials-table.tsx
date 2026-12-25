import { LaborLine } from "./project-labor";
import { equipmentStatusLabel } from "@shared/projects/equipment-status";
import { useState } from "react";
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
import { Badge } from "@/components/ui/badge";
import { toneClasses } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { nativeSelectClass } from "@/components/ui/kit-styles";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MoreHorizontal, ChevronDown, Info, CheckCircle2, XCircle, MessageSquare, Truck, Copy, AlertCircle } from "lucide-react";
import type { Item } from "@shared/schema/projects";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { COLOR_CSS_MAP } from "@/pages/projects-app/lib/status-colors";
import { sortStatusOptionsForDisplay } from "@/pages/projects-app/lib/dropdown-options";
import { MobilePicker } from "@/pages/projects-app/components/mobile-picker";
import { useIsMobile } from "@/pages/projects-app/hooks/use-mobile";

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
  planned?: boolean;
  items: Item[];
  onItemClick: (itemId: string) => void;
  projectId: string;
  isEditMode?: boolean;
  selectedItems?: Set<string>;
  onToggleSelect?: (itemId: string) => void;
  onBatchSelect?: (itemIds: string[], selected: boolean) => void;
  packageMatches?: Map<string, PackageMatch>;
}

export function MaterialsTable({ items: allItems, planned = false, onItemClick, projectId, isEditMode = false, selectedItems = new Set(), onToggleSelect, onBatchSelect, packageMatches }: MaterialsTableProps) {
  // PRO-303 option F: never render dropped rows (qty 0, never ordered),
  // on desktop or mobile, even if a caller passes them in.
  const items = allItems.filter((item) => !isDroppedItem(item));
  const [scrollingItemId, setScrollingItemId] = useState<string | null>(null);
  const { toast } = useToast();
  const isMobile = useIsMobile();

  const [mobilePicker, setMobilePicker] = useState<{
    type: "status";
    itemId: string;
    currentValue: string | null;
  } | null>(null);

  const handleNameClick = (itemId: string, e: React.MouseEvent<HTMLParagraphElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    // Names wrap to two lines; tapping a longer one shows it in full.
    if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth || scrollingItemId === itemId) {
      setScrollingItemId(scrollingItemId === itemId ? null : itemId);
    }
  };

  const { data: dropdownOptions = [] } = useQuery<DropdownOption[]>({
    queryKey: ["/api/dropdown-options"],
  });

  const { data: commentCounts = {} } = useQuery<Record<string, number>>({
    queryKey: ["/api/projects", projectId, "comment-counts"],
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

  // The desktop table (md and wider) is always editable inline; the mobile
  // cards still require the page's Edit mode.
  const desktopEditable = true;

  const renderPickupLocation = (item: Item, layout: "mobile" | "desktop") => {
    const mobile = layout === "mobile";
    const editable = mobile ? isEditMode : desktopEditable;
    if (!editable) return <span className={`${itemValue} max-w-full`} title={item.pickupLocation1 || undefined}>{item.pickupLocation1 || "—"}</span>;
    const values = Array.from(new Set([
      ...locationOptions.map(option => option.value),
      "On-Site",
      ...(item.pickupLocation1 ? [item.pickupLocation1] : []),
    ]));
    const select = (
      <select
        data-native-editor="material-pickup"
        aria-label={`Pickup location for ${item.itemName || "item"}`}
        value={item.pickupLocation1 || ""}
        title={item.pickupLocation1 || "Not set"}
        onClick={event => event.stopPropagation()}
        onChange={event => updateItemMutation.mutate({
          itemId: item.id, updates: { pickupLocation1: event.target.value },
        })}
        className={mobile ? `${itemField} opacity-0 cursor-pointer` : cn(nativeSelectClass, "h-8 w-full")}
        data-testid={`select-pickup-location-${item.id}`}
      >
        <option value="">Not set</option>
        {values.map(value => <option key={value} value={value}>{value}</option>)}
      </select>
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

  // Quiet badges (component-Badge.md): small, no outline, soft ground.
  const quietBadge = "rounded-md border-0 px-2 py-0.5 text-xs font-medium shadow-none";

  const getReadyStatusBadge = (status: string | null) => {
    switch (status) {
      case "Yes":
        return <Badge variant="secondary" className={`${quietBadge} ${toneClasses.ok} w-[72px] justify-center`}>Staged</Badge>;
      case "Taken":
        return <Badge variant="secondary" className={`${quietBadge} ${toneClasses.info} w-[72px] justify-center`}>Taken</Badge>;
      case "N/A":
        return <Badge variant="secondary" className={`${quietBadge} ${toneClasses.neutral} w-[72px] justify-center`}>N/A</Badge>;
      default:
        return <Badge variant="secondary" className={`${quietBadge} ${toneClasses.danger} w-[72px] justify-center`}>Unstaged</Badge>;
    }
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
    const baseClass = `${quietBadge} w-[112px] justify-center truncate gap-1`;
    // SPN-040: stored "Staples" shows as "NextFab".
    const label = (text: string) => <>{trackingIcon}{equipmentStatusLabel(text)}</>;
    if (!status || status === "-" || status === "- -") {
      return <Badge variant="secondary" className={`bg-gray-500/10 text-gray-500 ${baseClass}`}>{label("-")}</Badge>;
    }
    const statusLower = status.toLowerCase();
    const customColor = statusColorMap.get(statusLower);
    if (customColor && COLOR_CSS_MAP[customColor]) {
      const c = COLOR_CSS_MAP[customColor];
      return <Badge variant="secondary" className={`${c.bg} ${c.text} ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "not ordered") {
      return <Badge variant="secondary" className={`bg-gray-600/15 text-gray-600 dark:text-gray-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "ordered") {
      return <Badge variant="secondary" className={`bg-yellow-500/10 text-yellow-700 dark:text-yellow-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("out for delivery")) {
      return <Badge variant="secondary" className={`bg-orange-500/10 text-orange-700 dark:text-orange-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("transit")) {
      return <Badge variant="secondary" className={`bg-blue-500/10 text-blue-700 dark:text-blue-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "van") {
      return <Badge variant="secondary" className={`bg-orange-500/10 text-orange-700 dark:text-orange-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "locker") {
      return <Badge variant="secondary" className={`bg-lime-800/20 text-lime-800 dark:text-lime-600 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "on-site" || statusLower === "onsite") {
      return <Badge variant="secondary" className={`bg-green-400/20 text-green-600 dark:text-green-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "client supplied") {
      return <Badge variant="secondary" className={`bg-pink-500/15 text-pink-700 dark:text-pink-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower === "returned") {
      return <Badge variant="secondary" className={`bg-red-500/10 text-red-700 dark:text-red-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("staple")) {
      return <Badge variant="secondary" className={`bg-red-500/10 text-red-700 dark:text-red-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("order") || statusLower.includes("pending")) {
      return <Badge variant="secondary" className={`bg-blue-500/10 text-blue-700 dark:text-blue-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("ship")) {
      return <Badge variant="secondary" className={`bg-purple-500/10 text-purple-700 dark:text-purple-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("deliver") || statusLower.includes("receiv") || statusLower.includes("arrived")) {
      return <Badge variant="secondary" className={`bg-green-500/10 text-green-700 dark:text-green-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("back") || statusLower.includes("delay") || statusLower.includes("issue")) {
      return <Badge variant="secondary" className={`bg-red-500/10 text-red-700 dark:text-red-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    if (statusLower.includes("pick") || statusLower.includes("ready")) {
      return <Badge variant="secondary" className={`bg-amber-500/10 text-amber-700 dark:text-amber-400 ${baseClass}`}>{label(status)}</Badge>;
    }
    return <Badge variant="secondary" className={`bg-gray-500/10 text-gray-700 dark:text-gray-400 ${baseClass}`}>{label(status)}</Badge>;
  };

  const getTrackingIndicator = (itemId: string, itemStatus?: string | null) => {
    if (!itemStatus?.toLowerCase().includes("staple")) return null;
    const match = packageMatches?.get(itemId);
    if (!match) return null;
    const formatStatus = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="inline-flex items-center shrink-0 text-green-600 dark:text-green-400" data-testid={`tracking-icon-${itemId}`}>
            <Truck className="h-3.5 w-3.5" />
          </div>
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
          const installedClass = "flex items-center gap-1 px-1.5 py-0.5 rounded-md";
          const installedBadge = <>
            {getInstalledBadge(item.installed)}
            <span className="text-xs text-muted-foreground">Installed</span>
          </>;
          return (
            <div
              key={item.id}
              className={`transition-colors last:rounded-b-xl ${isReturned ? "opacity-60" : ""} ${
                isEditMode && isSelected 
                  ? 'bg-primary/5' 
                  : ''
              }`}
              data-testid={`row-item-${item.id}`}
            >
              {/* Item name header with view button */}
              <div className="flex min-h-10 items-center justify-between gap-2 px-3 pt-1">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <div className={isEditMode ? "flex" : "hidden"}>
                    <Checkbox 
                      checked={isSelected} 
                      onCheckedChange={() => onToggleSelect?.(item.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="relative size-3.5 after:absolute after:-inset-3"
                      aria-label={`Select ${item.itemName || "item"}`}
                      data-testid={`checkbox-item-${item.id}`}
                    />
                  </div>
                  {isEditMode ? (
                    <label className={`${editor} flex-1`}>
                      <textarea
                        data-native-editor="material-name"
                        rows={2}
                        enterKeyHint="done"
                        defaultValue={item.itemName || ""}
                        className="project-item-field resize-none px-2 font-medium"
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
                  ) : (
                    <p
                      className={`text-sm font-medium leading-[18px] break-words cursor-pointer ${
                        scrollingItemId === item.id ? "" : "line-clamp-2"
                      }`}
                      onClick={(e) => handleNameClick(item.id, e)}
                      data-testid={`text-item-name-${item.id}`}
                    >
                      {item.itemName || <span className="text-muted-foreground italic">No name</span>}
                    </p>
                  )}
                </div>
                <div className={`flex items-center gap-1 shrink-0`}>
                  {isEditMode ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 text-muted-foreground"
                      aria-label={`Duplicate ${item.itemName || "item"}`}
                      onClick={(e) => { e.stopPropagation(); duplicateItemMutation.mutate(item.id); }}
                      data-testid={`button-duplicate-mobile-${item.id}`}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-9 text-muted-foreground"
                        onClick={() => onItemClick(item.id)}
                        aria-label={`View details for ${item.itemName || "item"}`}
                        data-testid={`button-view-${item.id}`}
                      >
                        <Info className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
              
              {/* Details section */}
              <div className="px-3 pt-1 pb-0.5" onClick={!isEditMode ? (e) => e.stopPropagation() : undefined}>
                {/* Quantities row */}
                <div className="grid grid-cols-3 gap-1 text-center text-label">
                  {(["Required", "Ordered"] as const).map(label => {
                    const field = label === "Required" ? "qtyRequired" : "qtyOrdered";
                    const quantity = item[field] ?? 0;
                    return (
                      <div key={field} className="flex min-w-0 flex-col items-center">
                        <span className="text-muted-foreground">{label}</span>
                        {isEditMode ? (
                          <span className={`${compactField} w-12 max-w-full`}>
                            <input
                              data-native-editor="material-quantity"
                              key={quantity}
                              type="number"
                              inputMode="numeric"
                              min="0"
                              max="2147483647"
                              defaultValue={quantity}
                              aria-label={label}
                              className={`${itemField} [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none`}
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
                        ) : <span className={itemValue}>{quantity}</span>}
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
                  {isEditMode && canStage ? (
                    <button type="button" className="cursor-pointer" data-testid={`button-ready-toggle-${item.id}`}
                      onClick={() => {
                        const current = item.inBinReady || "No";
                        const next = current === "No" ? "Yes" : current === "Yes" ? "Taken" : "No";
                        updateReadyStatus(item.id, next);
                      }}>
                      {readyBadge}
                    </button>
                  ) : <div data-testid={`button-ready-toggle-${item.id}`}>{readyBadge}</div>}
                  <div className="flex items-center justify-center min-w-0">
                    {isEditMode ? (
                      <button type="button" className="flex min-w-0 cursor-pointer items-center gap-1"
                        aria-haspopup="dialog" aria-expanded={mobilePicker?.itemId === item.id}
                        data-testid={`button-status-${item.id}`}
                        onClick={() => setMobilePicker({ type: "status", itemId: item.id, currentValue: item.lastUpdatedStatus1 })}>
                        {orderBadge}
                      </button>
                    ) : <div className="flex min-w-0" data-testid={`button-status-${item.id}`}>{orderBadge}</div>}
                  </div>
                  {isEditMode ? (
                    <button type="button" className={`${installedClass} cursor-pointer`} aria-pressed={item.installed === "Yes"}
                      data-testid={`button-toggle-installed-${item.id}`}
                      onClick={() => updateInstalledStatus(item.id, item.installed === "Yes" ? "No" : "Yes")}>
                      {installedBadge}
                    </button>
                  ) : (
                    <div className={installedClass} data-testid={`button-toggle-installed-${item.id}`}>
                      {installedBadge}
                      <span className="sr-only">{item.installed || "Unknown"}</span>
                    </div>
                  )}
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
              <TableHead className={`w-10 ${isEditMode ? "visible" : "hidden"}`}>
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
              <TableHead className="min-w-[158px]">Est. labor</TableHead>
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
                <TableCell className={isEditMode ? "visible" : "hidden"} onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={selectedItems.has(item.id)}
                    onCheckedChange={() => onToggleSelect?.(item.id)}
                    data-testid={`checkbox-item-${item.id}`}
                  />
                </TableCell>
                <TableCell className="font-medium">
                  {desktopEditable ? (
                    <Input
                      key={`name-${item.itemName || ""}`}
                      defaultValue={item.itemName || ""}
                      className="h-8 min-w-[220px]"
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
                  ) : (
                    <div className="flex items-center gap-1.5 max-w-[300px]">
                      <span className="truncate" title={item.itemName || ""}>
                        {item.itemName || <span className="text-muted-foreground italic">No name</span>}
                      </span>
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <span className="block max-w-[12rem] truncate text-muted-foreground text-xs" title={item.modelPartSku || ""} data-testid={`text-model-${item.id}`}>
                    {item.modelPartSku || ""}
                  </span>
                </TableCell>
                <TableCell><LaborLine items={[item]} product planned={planned} /></TableCell>
                <TableCell className="text-right tabular-nums">{item.qtyRequired || 0}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {desktopEditable ? (
                    <Input
                      type="number"
                      min="0"
                      key={`qty-${item.qtyOrdered || 0}`}
                      defaultValue={item.qtyOrdered || 0}
                      className="h-8 w-16 ml-auto text-right tabular-nums"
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
                  ) : (
                    item.qtyOrdered || 0
                  )}
                </TableCell>
                <TableCell onClick={(e) => e.stopPropagation()}>
                  {NA_STATUSES.includes((item.lastUpdatedStatus1 || "").toLowerCase()) ? (
                    <span data-testid={`button-toggle-ready-${item.id}`}>
                      {getReadyStatusBadge("N/A")}
                    </span>
                  ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={!desktopEditable}>
                      <button
                        className={desktopEditable ? "cursor-pointer" : "cursor-default"}
                        onClick={(e) => !desktopEditable && e.preventDefault()}
                        data-testid={`button-toggle-ready-${item.id}`}
                      >
                        {getReadyStatusBadge(item.inBinReady)}
                      </button>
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
                      <DropdownMenuTrigger asChild disabled={!desktopEditable}>
                        <button 
                          className={desktopEditable ? "cursor-pointer" : "cursor-default"} 
                          onClick={(e) => !desktopEditable && e.preventDefault()}
                          data-testid={`button-status-${item.id}`}
                        >
                          {getStatusBadge(item.lastUpdatedStatus1, getTrackingIndicator(item.id, item.lastUpdatedStatus1))}
                        </button>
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
                          className="text-muted-foreground"
                          data-testid={`menu-status-${item.id}-clear`}
                        >
                          Clear
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <div className="px-2 py-1.5">
                          <Input
                            placeholder="Custom status..."
                            className="h-8 text-sm"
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
                    <DropdownMenuTrigger asChild disabled={!desktopEditable}>
                      <button
                        className={desktopEditable ? "cursor-pointer" : "cursor-default"}
                        onClick={(e) => !desktopEditable && e.preventDefault()}
                        aria-label={`Installation status, ${item.installed || "unknown"}`}
                        data-testid={`button-toggle-installed-${item.id}`}
                      >
                        {getInstalledBadge(item.installed)}
                      </button>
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
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${item.itemName || "item"}`} data-testid={`button-item-menu-${item.id}`}>
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => onItemClick(item.id)}>
                        <Info className="h-4 w-4 mr-2" />
                        View Details
                      </DropdownMenuItem>
                      {isEditMode && (
                        <DropdownMenuItem 
                          onClick={() => duplicateItemMutation.mutate(item.id)}
                          data-testid={`button-duplicate-${item.id}`}
                        >
                          <Copy className="h-4 w-4 mr-2" />
                          Duplicate
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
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
