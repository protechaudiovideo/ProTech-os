import { cn } from "@/lib/utils";
import { rowPad } from "@/components/ui/collection-styles";
import { Checkbox } from '@/components/ui/checkbox';
import { packageEditHandlers } from "../lib/inline-edit";
import { packageActionTarget, packageTitle } from "../lib/package-title";
import { packageLocationText } from "../lib/package-location";
import { destination } from "./delivery-location";
import { useState, useRef, useCallback, useEffect } from "react";
import { Card } from "@/components/ui/card";
import { amazonOrderNumber, getCarrierLabel, getCarrierTrackingUrl } from "@/pages/protrack-app/components/carrier-icon";
import { StatusSelector } from "@/pages/protrack-app/components/status-selector";
import { ProgressTracker } from "@/pages/protrack-app/components/progress-tracker";
import { LabelBadge, LabelColors } from "@/pages/protrack-app/components/label-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { MapPin, Clock, Truck, ExternalLink, Copy, Plus, FileText, Check, X, Camera, CheckCheck, Trash2, RotateCcw } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { CameraCapture } from "@/pages/protrack-app/components/camera-capture";
import type { Package, PackageWithLabels, PackageStatus, Label, ProcessedLocation } from "@shared/schema/protrack";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatEstimatedDelivery, formatDeliveryTimestamp } from "@/pages/protrack-app/lib/date-utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const LABEL_COLORS = [
  "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6",
  "#3b82f6", "#8b5cf6", "#ec4899", "#6b7280"
];


function getAmazonLocationFromStatus(status: PackageStatus): string {
  switch (status) {
    case 'pending':
      return 'Order placed';
    case 'in_transit':
      return 'On the way';
    case 'out_for_delivery':
      return 'Out for delivery';
    case 'delivered':
      return 'Delivered';
    case 'exception':
      return 'Delivery issue';
    default:
      return 'Processing';
  }
}

interface PackageCardProps {
  showCamera: boolean;
  layout: "grid" | "list";
  pkg: PackageWithLabels;
  onClick?: () => void;
  onLongPress?: () => void;
  isSelected?: boolean;
  onSelect?: () => void;
  onProcess?: () => void;
  onDelete?: () => void;
  onUnarchive?: () => void;
  actionsDisabled?: boolean;
}

export function PackageCard({ layout, showCamera, pkg, onClick, onLongPress, isSelected = false, onSelect, onProcess, onDelete, onUnarchive, actionsDisabled = false }: PackageCardProps) {
  const { toast } = useToast();
  const tiles = layout === "grid";
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false);
  const longPressTimer = useRef<NodeJS.Timeout | null>(null);
  const isLongPress = useRef(false);

  // Inline editing state
  const nameInput = useRef<HTMLInputElement>(null);
  const [editedName, setEditedName] = useState(pkg.name || "");
  const [hasManuallyRenamed, setHasManuallyRenamed] = useState(pkg.nameManuallyEdited ?? false);
  const [editedPO, setEditedPO] = useState(pkg.poNumber || "");
  const [isEditingName, setIsEditingName] = useState(false);
  const [isEditingPO, setIsEditingPO] = useState(false);

  // Status change state
  const [showLocationDialog, setShowLocationDialog] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState<string>("locker");
  const [customLocation, setCustomLocation] = useState("");

  useEffect(() => {
    setHasManuallyRenamed(pkg.nameManuallyEdited ?? false);
  }, [pkg.id, pkg.nameManuallyEdited]);

  const handleTouchStart = useCallback((e: React.TouchEvent | React.MouseEvent) => {
    // Skip touch handling for form inputs and buttons - let them handle focus natively
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.closest('input, textarea, button:not([data-action-surface="record"])')) {
      return;
    }

    isLongPress.current = false;
    longPressTimer.current = setTimeout(() => {
      isLongPress.current = true;
      onLongPress?.();
    }, 750);
  }, [onLongPress]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    // Skip handling for form inputs and buttons - let them handle focus natively
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.closest('input, textarea, button:not([data-action-surface="record"])')) {
      return;
    }

    // Prevent text selection during long press
    e.preventDefault();
    handleTouchStart(e);
  }, [handleTouchStart]);

  const handleTouchEnd = useCallback((e?: React.TouchEvent | React.MouseEvent) => {
    // Skip handling for form inputs and buttons - let them handle focus natively
    if (e) {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.closest('input, textarea, button:not([data-action-surface="record"])')) {
        return;
      }
    }

    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  const handleClick = useCallback(() => {
    if (!isLongPress.current) {
      onClick?.();
    }
    isLongPress.current = false;
  }, [onClick]);
  const [showNewLabelForm, setShowNewLabelForm] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState(LABEL_COLORS[0]);

  const displayName = packageTitle(pkg);
  const actionTarget = packageActionTarget(displayName, pkg.trackingNumber);
  const orderOnly = pkg.carrier === "amazon" && amazonOrderNumber(pkg.trackingNumber);
  const packageLabel = pkg.labels?.[0];

  const { data: allLabels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const onLabelError = (error: Error) => {
    setLabelPopoverOpen(false);
    void queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    toast({ title: "status" in error && error.status === 409 ? "This package already has a label" : "Failed to add label", variant: "destructive" });
  };

  const addLabelMutation = useMutation({
    mutationFn: async ({ labelId, labelName }: { labelId: string; labelName: string }) => {
      await apiRequest("POST", `/api/packages/${pkg.id}/labels/${labelId}`);
      // Preserve user-entered package names when labels change.
      if (!pkg.name?.trim() && pkg.carrier !== 'amazon' && !hasManuallyRenamed) {
        await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name: `${labelName} Package` });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      setLabelPopoverOpen(false);
    },
    onError: onLabelError,
  });

  const createLabelMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/labels", { name: newLabelName, color: newLabelColor });
      return res.json();
    },
    onSuccess: async (newLabel: Label) => {
      queryClient.invalidateQueries({ queryKey: ["/api/labels"] });
      await apiRequest("POST", `/api/packages/${pkg.id}/labels/${newLabel.id}`);
      // Preserve user-entered package names when labels change.
      if (!pkg.name?.trim() && pkg.carrier !== 'amazon' && !hasManuallyRenamed) {
        await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name: `${newLabel.name} Package` });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      setNewLabelName("");
      setNewLabelColor(LABEL_COLORS[0]);
      setShowNewLabelForm(false);
      setLabelPopoverOpen(false);
    },
    onError: onLabelError,
  });

  // Inline update mutations
  const updateNameMutation = useMutation({
    mutationFn: async (name: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setHasManuallyRenamed(true);
      setIsEditingName(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update name", variant: "destructive" });
      setEditedName(pkg.name || "");
    },
  });

  const updatePOMutation = useMutation({
    mutationFn: async (poNumber: string | null) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { poNumber });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setIsEditingPO(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update P.O.", variant: "destructive" });
      setEditedPO(pkg.poNumber || "");
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ status, processedLocation }: { status: PackageStatus; processedLocation?: ProcessedLocation }) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}/status`, { status, processedLocation });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    },
    onError: (error: Error) => {
      if (error.message.includes('PHOTOS_REQUIRED') || error.message.includes('photos required')) {
        toast({ title: "Photos required", description: "Please take at least 1 photo before processing.", variant: "destructive" });
      } else {
        toast({ title: "Error", description: "Failed to update status.", variant: "destructive" });
      }
    },
  });

  const handleStatusChange = (status: PackageStatus) => {
    if (status === 'processed') {
      setSelectedLocation('locker');
      setShowLocationDialog(true);
    } else {
      updateStatusMutation.mutate({ status });
    }
  };

  const handleSaveName = () => {
    if (updateNameMutation.isPending) return;
    const trimmedName = editedName.trim();
    if (trimmedName && trimmedName !== pkg.name) {
      updateNameMutation.mutate(trimmedName);
    } else {
      setIsEditingName(false);
      setEditedName(pkg.name || "");
    }
  };

  const handleSavePO = () => {
    if (updatePOMutation.isPending) return;
    const trimmedPO = editedPO.trim();
    if (trimmedPO !== (pkg.poNumber || "")) {
      updatePOMutation.mutate(trimmedPO || null);
    } else {
      setIsEditingPO(false);
    }
  };

  // Show estimated delivery if it exists (carrier APIs provide accurate dates)
  // Format in EST timezone
  const estimatedDelivery = formatEstimatedDelivery(pkg.estimatedDelivery);

  // Format delivery timestamp for delivered packages
  const deliveryTime = formatDeliveryTimestamp(pkg.actualDelivery);

  // For Amazon packages, show status-based location instead of actual location
  const displayLocation = pkg.carrier === 'amazon'
    ? getAmazonLocationFromStatus(pkg.status)
    : packageLocationText(pkg.currentLocation || "Awaiting scan");

  const handleCopyTracking = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(pkg.trackingNumber).then(() => {
      toast({ title: "Copied", description: "Tracking number copied" });
    }).catch(() => {});
  };

  const showCopyButton = !orderOnly && !!pkg.trackingNumber;

  // One CameraCapture for both the "Est. delivery" and the "Delivered" footer.
  const camera = (
    <CameraCapture
      showCamera={showCamera}
      packageId={pkg.id} packageName={actionTarget} variant="card" photoCount={pkg.photos?.length || 0}
      packageStatus={pkg.status}
      onProcess={() => {
        setSelectedLocation('locker');
        setCustomLocation('');
        setShowLocationDialog(true);
      }}
    />
  );
  const chipHit = "inline-flex min-w-0 items-center -my-1";
  const chipPill = "inline-flex gap-1 items-center min-w-0 text-small text-ink-muted";
  const name = (
    <div className="min-w-0 flex items-start gap-2">
      {onSelect && (
        <Checkbox
          checked={isSelected}
          onChange={() => onSelect()}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          aria-label={`Select ${displayName}`}
          disabled={actionsDisabled}
          className="hidden sm:block mt-0.5"
          data-testid={`checkbox-package-${pkg.id}`}
        />
      )}
      <div className="min-w-0 flex-1">
        {isEditingName ? (
          <div className="flex min-w-0 items-center gap-1" {...packageEditHandlers(handleSaveName, () => {
            setIsEditingName(false);
            setEditedName(pkg.name || "");
          })}>
            <div className="relative flex-1 min-w-0">
              <Input
                ref={nameInput}
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
                density="compact" className="pr-7 w-full"
                aria-label="Package name"
                data-testid={`input-edit-name-${pkg.id}`}
                autoFocus
              />
              {editedName && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tabIndex={0}
                  tone="muted" className="absolute right-1 top-1/2 size-5 -translate-y-1/2 hover:text-foreground [&_svg]:size-3"
                  data-tap="inline"
                  onClick={() => {
                    nameInput.current?.focus();
                    setEditedName("");
                  }}
                  aria-label="Clear package name"
                  data-testid={`button-clear-name-${pkg.id}`}
                >
                  <X className="h-3 w-3" />
                </Button>
              )}
            </div>
            <Button type="button" tabIndex={0} size="sm" variant="ghost" iconOnly="always" aria-label={`Save name for ${actionTarget}`}
              onClick={handleSaveName} disabled={updateNameMutation.isPending}>
              <Check className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 items-start gap-1">
            <h3 className="flex min-w-0 items-center text-row font-semibold">
              <Button type="button" surface="record" title={displayName} data-tap="inline">
                <span className="line-clamp-2" data-testid={`text-package-name-${pkg.id}`}>{displayName}</span>
              </Button>
            </h3>
            {!tiles && !!pkg.photos?.length && <Camera aria-label="Has photos" className="mt-0.5 size-icon shrink-0 text-ink-muted @2xl:hidden" />}
            <Button type="button" variant="ghost" size="sm"
              iconOnly="always" tone="muted" className={tiles ? "-my-1 self-start" : "-my-1 self-start ml-auto"}
              aria-label="Rename"
              onClick={(e) => { e.stopPropagation(); setEditedName(pkg.name || ""); setIsEditingName(true); }}
              data-testid={`button-edit-name-${pkg.id}`}
            >
              <EditIcon />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
  const status = (
    <StatusSelector
      packageName={actionTarget}
      badgeClassName={tiles ? undefined : "max-w-full !h-auto !whitespace-normal !shrink"}
      className={tiles ? undefined : "max-w-full"}
      currentStatus={pkg.status}
      onStatusChange={handleStatusChange}
      disabled={updateStatusMutation.isPending}
    />
  );
  const destinationName = destination(pkg.deliveryLocation);
  const carrierName = getCarrierLabel(pkg.carrier);
  const tracking = (
    <div className="flex min-w-0 items-center gap-1" data-testid={`row-tracking-${pkg.id}`}>
      {!orderOnly && <span className="text-small text-ink-muted">{carrierName}</span>}
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        {(() => {
          const trackingUrl = getCarrierTrackingUrl(pkg.carrier, pkg.trackingNumber, pkg.amazonTrackingUrl);
          return trackingUrl ? (
            <a
              title={orderOnly ? "View Amazon order" : pkg.trackingNumber}
              href={trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                if (!orderOnly) navigator.clipboard.writeText(pkg.trackingNumber).catch(() => {});
              }}
              className="flex h-8 min-w-0 items-center gap-1 tabular-nums text-small text-primary hover:underline"
              data-testid={`link-tracking-${pkg.id}`}
            >
              <span className={orderOnly ? "truncate font-sans" : "truncate"}>{orderOnly ? (tiles ? "View Amazon order" : "View order") : pkg.trackingNumber}</span>
              <ExternalLink className="h-3 w-3 flex-shrink-0" />
            </a>
          ) : (
            <p className="truncate tabular-nums text-small text-muted-foreground" data-testid={`text-tracking-${pkg.id}`}>
              {pkg.trackingNumber}
            </p>
          );
        })()}
        {showCopyButton && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly="always" tone="muted"
            className={tiles ? undefined : "ml-auto"}
            aria-label="Copy tracking number"
            onClick={handleCopyTracking}
            data-testid={`button-copy-tracking-${pkg.id}`}
          >
            <Copy className="h-3 w-3" />
          </Button>
        )}
      </div>
    </div>
  );
  const vendor = (
    <div className="flex min-w-0 items-center gap-1">
      {packageLabel ? (
        tiles ? <LabelBadge label={packageLabel} size="sm" className="max-w-full" />
       : <span title={packageLabel.name} data-testid={'badge-label-'+packageLabel.id} className="truncate text-small text-ink-muted">{packageLabel.name}</span>
      ) : (
        <Popover open={labelPopoverOpen} onOpenChange={(open) => {
          setLabelPopoverOpen(open);
          if (!open) {
            setShowNewLabelForm(false);
            setNewLabelName("");
          }
        }}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              surface="cell"
              className={chipHit}
              onClick={(e) => e.stopPropagation()}
              disabled={addLabelMutation.isPending || createLabelMutation.isPending}
              data-testid={`button-add-label-${pkg.id}`}
            >
              <span className={chipPill}>Add Label <Plus className="h-3 w-3" /></span>
            </Button>
          </PopoverTrigger>
          <PopoverContent inset="compact" className="w-48" align="end" onClick={(e) => e.stopPropagation()}>
            {showNewLabelForm ? (
              <div className="space-y-2">
                <Input
                  placeholder="Label name"
                  aria-label="Label name"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  density="compact"
                  data-testid="input-new-label-name"
                  onClick={(e) => e.stopPropagation()}
                />
                <LabelColors colors={LABEL_COLORS} value={newLabelColor} onChange={setNewLabelColor} compact />
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="flex-1"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowNewLabelForm(false);
                      setNewLabelName("");
                    }}
                    data-testid="button-cancel-new-label"
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    className="flex-1"
                    disabled={!newLabelName.trim() || createLabelMutation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      createLabelMutation.mutate();
                    }}
                    data-testid="button-create-label"
                  >
                    Create
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                {allLabels.map((label) => (
                  <Button surface="result"
                    key={label.id}
                    type="button"

                    onClick={(e) => {
                      e.stopPropagation();
                      setLabelPopoverOpen(false);
                      addLabelMutation.mutate({ labelId: label.id, labelName: label.name });
                    }}
                    data-testid={`button-select-label-${label.id}`}
                  >
                    <div
                      className="h-3 w-3 rounded-full flex-shrink-0"
                      style={{ backgroundColor: label.color }}
                    />
                    <span className="text-sm truncate">{label.name}</span>
                  </Button>
                ))}
                <Button surface="result"
                  type="button"
                  className="mt-1 border-t border-border pt-2"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowNewLabelForm(true);
                  }}
                  data-testid="button-add-new-label"
                >
                  <Plus className="h-3 w-3 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">Add new label</span>
                </Button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
  const order = (
    <div className="flex min-w-0 items-center">
      {isEditingPO ? (
        <div className="flex min-w-0 items-center gap-1" {...packageEditHandlers(handleSavePO, () => {
          setIsEditingPO(false);
          setEditedPO(pkg.poNumber || "");
        })}>
          <Input
            value={editedPO}
            onChange={(e) => setEditedPO(e.target.value)}
            placeholder="P.O. #"
            density="inline" className="w-24 min-w-0"
            aria-label="Purchase order number"
            data-testid={`input-edit-po-${pkg.id}`}
            autoFocus
          />
          <Button type="button" tabIndex={0} size="sm" variant="ghost" iconOnly="always" className="-my-1" aria-label={`Save purchase order number for ${actionTarget}`}
            onClick={handleSavePO} disabled={updatePOMutation.isPending}>
            <Check className="h-3 w-3" />
          </Button>
        </div>
      ) : pkg.poNumber ? (
        <Button surface="cell" type="button"
          onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
          className={chipHit}
          data-testid={`badge-po-${pkg.id}`}
        >
          <span className={`${chipPill} min-w-0`}>
            <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
            <span className="truncate" title={pkg.poNumber}>{pkg.poNumber}</span>

          </span>
        </Button>
      ) : (
        <Button
          type="button" surface="cell"
          className={chipHit}
          onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
          data-testid={`button-add-po-${pkg.id}`}
        >
          <span className={chipPill}>
            <FileText className="h-3 w-3" />
            Add P.O.
          </span>
        </Button>
      )}
    </div>
  );
  const where = (
    <span title={'Destination · '+destinationName} data-testid={`badge-delivery-location-${tiles ? "card-" : ""}${pkg.id}`}
      className="flex min-w-0 items-center gap-1 text-small text-ink-muted">
      <MapPin className="size-3 shrink-0" />
      <span className="truncate">{destinationName}</span>
    </span>
  );
  const movement = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-small text-ink-muted">
      {displayLocation && displayLocation.toLowerCase() !== pkg.status.replaceAll('_',' ') && (
        <p className="flex min-w-0 items-baseline gap-1">
          <Truck className="mt-0.5 h-3 w-3 flex-shrink-0" />
          <span className="min-w-0 truncate" title={displayLocation} data-testid={`text-location-${pkg.id}`}>
            {displayLocation}
          </span>
        </p>
      )}
      {pkg.status === 'canceled' ? (
        <p className="truncate">Delivery canceled</p>
      ) : pkg.status !== 'delivered' ? (
        <p className="truncate">
          ETA{" "}
          <span className="font-medium text-foreground" data-testid={`text-eta-${pkg.id}`}>
            {estimatedDelivery || "Pending"}
          </span>
        </p>
      ) : (
        <p className="truncate">

          {deliveryTime ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="font-medium text-ink-muted cursor-help" data-testid={`text-delivery-time-${pkg.id}`}>
                  {deliveryTime.label}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <p>{deliveryTime.tooltip}</p>
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className="italic" data-testid={`text-delivery-time-${pkg.id}`}>
              Time unavailable
            </span>
          )}
        </p>
      )}
    </div>
  );
  const actions = (
    <div className="flex shrink-0 items-center gap-1">
      {(onProcess || onUnarchive) && (
        <div className="hidden sm:flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {pkg.status === 'processed' ? (
            onUnarchive && <Button size="sm" variant="outline" inset="compact" className="gap-1" onClick={onUnarchive} disabled={actionsDisabled} title="Mark as active">
              <RotateCcw className="h-3.5 w-3.5" /> Active
            </Button>
          ) : pkg.status !== 'canceled' && onProcess && (
            <Button size="sm" variant="outline" inset="compact" className="gap-1" onClick={onProcess} disabled={actionsDisabled} title="Process package" data-testid={`button-process-package-${pkg.id}`}>
              <CheckCheck className="h-3.5 w-3.5" /> Process
            </Button>
          )}
        </div>
      )}
      {/* The hidden picker dispatches its own click. Keep it inside the photo tools. */}
      <div className="flex shrink-0 items-center gap-1" onClick={e => e.stopPropagation()}>
        {camera}
        {onDelete && (
          <Button size="icon" variant="ghost" tone="muted" className="hidden sm:inline-flex"
            onClick={event => { event.stopPropagation(); onDelete(); }} disabled={actionsDisabled}
            aria-label={`Package actions for ${actionTarget}`} title="Package actions" data-testid={`button-delete-package-${pkg.id}`}>
            <Trash2 />
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <Card variant={isSelected ? "selected" : tiles ? "standard" : "quiet"} density="compact"
      className={cn("cursor-pointer select-none", !tiles && "@2xl:col-span-full @2xl:grid @2xl:grid-cols-subgrid")}
        onClick={handleClick}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseUp={handleTouchEnd}
        onMouseLeave={handleTouchEnd}
        data-package-card="true"
        data-testid={`${tiles ? "card" : "list-row"}-package-${pkg.id}`}
      >
      {tiles ? (
        <div className={cn(rowPad, "flex h-full flex-col gap-1 transition-colors hover:bg-surface-sunk/60")}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">{name}</div>
            <div className="max-w-1/3">{vendor}</div>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2">
            {order}{where}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1">
            {status}
            <div className="min-w-0 flex-1 basis-28">{movement}</div>
            <div className={pkg.status === "delivered" ? "hidden min-[380px]:block" : "hidden sm:block"}><ProgressTracker status={pkg.status} compact /></div>
          </div>
          <div className="mt-auto flex items-center justify-between gap-x-1 border-t border-line pt-1">
            <div className="min-w-0 flex-1">{tracking}</div>
            {actions}
          </div>
        </div>
      ) : (
        <div className={cn(rowPad, "@max-xs:py-1 grid min-w-0 items-center gap-x-2 grid-cols-[minmax(0,1fr)_35%] @2xl:col-span-full @2xl:grid-cols-subgrid transition-colors hover:bg-surface-sunk/60")}>
          <div className="min-w-0">{name}</div>
          <div className="min-w-0 col-start-1 row-start-2 sm:pl-6 @2xl:pl-0 @2xl:col-start-2 @2xl:row-start-1">{tracking}</div>
          <div className="flex min-w-0 justify-end col-start-2 row-start-2 @2xl:col-start-3 @2xl:row-start-1 @2xl:justify-start">{status}</div>
          <div className="hidden min-w-0 items-center gap-2 pl-6 @2xl:flex @2xl:col-start-1 @2xl:row-start-2">
            {vendor}<span aria-hidden className="text-ink-muted">·</span>{order}
          </div>
          <div className="flex min-w-0 justify-end col-start-2 row-start-1 @2xl:row-start-2 @2xl:justify-start">{where}</div>
          <div className="hidden min-w-0 items-center gap-1 @2xl:flex @2xl:col-start-3 @2xl:row-start-2">
            {pkg.status === "delivered" && <Clock className="size-3 shrink-0 text-ink-muted" />}
            {movement}
          </div>
          <div className="hidden @2xl:block @2xl:col-start-4 @2xl:row-start-1 @2xl:row-span-2">{actions}</div>
        </div>
      )}
      <AlertDialog open={showLocationDialog} onOpenChange={setShowLocationDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where is this package being stored?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-2 space-y-3">
            <Select value={selectedLocation} onValueChange={(val) => {
              setSelectedLocation(val);
              if (val !== '__custom') setCustomLocation('');
            }}>
              <SelectTrigger aria-label="Storage location" data-testid="select-location">
                <SelectValue placeholder="Select location..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="locker">NextFab</SelectItem>
                <SelectItem value="on_site">On-Site</SelectItem>
                <SelectItem value="van">Van</SelectItem>
                <SelectItem value="Ben's House">Ben's House</SelectItem>
                <SelectItem value="__custom">Custom...</SelectItem>
              </SelectContent>
            </Select>
            {selectedLocation === '__custom' && (
              <Input
                placeholder="Enter location..."
                value={customLocation}
                onChange={(e) => setCustomLocation(e.target.value)}
                aria-label="Custom storage location"
                data-testid="input-custom-location-card"
                autoFocus
              />
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-location">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!selectedLocation || (selectedLocation === '__custom' && !customLocation.trim())}
              onClick={() => {
                const finalLocation = selectedLocation === '__custom' ? customLocation.trim() : selectedLocation;
                if (!finalLocation) return;
                updateStatusMutation.mutate({
                  status: 'processed',
                  processedLocation: finalLocation
                });
                setShowLocationDialog(false);
              }}
              data-testid="button-confirm-location"
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
