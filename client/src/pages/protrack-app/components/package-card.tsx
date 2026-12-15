import { useState, useRef, useCallback, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { getCarrierLabel, getCarrierTrackingUrl } from "@/pages/protrack-app/components/carrier-icon";
import { StatusBadge } from "@/pages/protrack-app/components/status-badge";
import { StatusSelector } from "@/pages/protrack-app/components/status-selector";
import { ProgressTracker } from "@/pages/protrack-app/components/progress-tracker";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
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
import { MapPin, ChevronDown, ChevronRight, Package as PackageIcon, Truck, CheckCircle2, AlertTriangle, HelpCircle, Timer, ExternalLink, Copy, Plus, FileText, Check, X, Camera, Archive, CheckCheck, Trash2, RotateCcw } from "lucide-react";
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

const DELIVERY_LOCATION_PRESETS = ["Staples", "On Site", "Ben's House"];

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

const statusIconConfig: Record<PackageStatus, { icon: typeof PackageIcon; colorClass: string }> = {
  pending: { icon: Timer, colorClass: "text-ink-muted" },
  in_transit: { icon: Truck, colorClass: "text-brand-ink" },
  out_for_delivery: { icon: Truck, colorClass: "text-warn" },
  delivered: { icon: CheckCircle2, colorClass: "text-ok" },
  picked_up: { icon: Archive, colorClass: "text-ok" },
  processed: { icon: CheckCheck, colorClass: "text-ink-muted" },
  exception: { icon: AlertTriangle, colorClass: "text-danger" },
  canceled: { icon: AlertTriangle, colorClass: "text-ink-muted" },
  unknown: { icon: HelpCircle, colorClass: "text-muted-foreground" },
};

function StatusIcon({ status, className = "" }: { status: PackageStatus; className?: string }) {
  const config = statusIconConfig[status] || statusIconConfig.unknown;
  const Icon = config.icon;
  return <Icon className={`${config.colorClass} ${className}`} />;
}

interface PackageCardProps {
  pkg: PackageWithLabels;
  onClick?: () => void;
  onLongPress?: () => void;
  isSelected?: boolean;
  isEditMode?: boolean;
  onSelect?: () => void;
  onProcess?: () => void;
  onDelete?: () => void;
  onUnarchive?: () => void;
  actionsDisabled?: boolean;
}

export function PackageCard({ pkg, onClick, onLongPress, isSelected = false, isEditMode = false, onSelect, onProcess, onDelete, onUnarchive, actionsDisabled = false }: PackageCardProps) {
  const { toast } = useToast();
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false);
  const longPressTimer = useRef<NodeJS.Timeout | null>(null);
  const isLongPress = useRef(false);
  
  // Inline editing state
  const [editedName, setEditedName] = useState(pkg.name || "");
  const [hasManuallyRenamed, setHasManuallyRenamed] = useState(pkg.nameManuallyEdited ?? false);
  const [editedPO, setEditedPO] = useState(pkg.poNumber || "");
  const [isEditingName, setIsEditingName] = useState(false);
  const [isEditingPO, setIsEditingPO] = useState(false);
  const [isEditingCustomDeliveryLocation, setIsEditingCustomDeliveryLocation] = useState(false);
  const [customDeliveryLocation, setCustomDeliveryLocation] = useState("");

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
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON' || target.closest('input, textarea, button')) {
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
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON' || target.closest('input, textarea, button')) {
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
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON' || target.closest('input, textarea, button')) {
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
  
  const packageLabels = pkg.labels || [];

  const { data: allLabels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const addLabelMutation = useMutation({
    mutationFn: async ({ labelId, labelName }: { labelId: string; labelName: string }) => {
      await apiRequest("POST", `/api/packages/${pkg.id}/labels/${labelId}`);
      // Preserve user-entered package names when labels change.
      if (pkg.carrier !== 'amazon' && !hasManuallyRenamed) {
        await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name: `${labelName} Package` });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      setLabelPopoverOpen(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to add label", variant: "destructive" });
    },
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
      if (pkg.carrier !== 'amazon' && !hasManuallyRenamed) {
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
    onError: () => {
      toast({ title: "Error", description: "Failed to create label", variant: "destructive" });
    },
  });

  const packageLabelIds = packageLabels.map(l => l.id);
  const availableLabels = allLabels.filter(l => !packageLabelIds.includes(l.id));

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

  const updateDeliveryLocationMutation = useMutation({
    mutationFn: async (deliveryLocation: string | null) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { deliveryLocation });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setIsEditingCustomDeliveryLocation(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update delivery location.", variant: "destructive" });
    },
  });

  const handleDeliveryLocationChange = (value: string) => {
    if (value === "__other__") {
      setCustomDeliveryLocation(
        pkg.deliveryLocation && !DELIVERY_LOCATION_PRESETS.includes(pkg.deliveryLocation)
          ? pkg.deliveryLocation
          : ""
      );
      setIsEditingCustomDeliveryLocation(true);
      return;
    }

    if (value === "__none__") {
      updateDeliveryLocationMutation.mutate(null);
      return;
    }

    updateDeliveryLocationMutation.mutate(value);
  };

  const handleSaveCustomDeliveryLocation = () => {
    const trimmed = customDeliveryLocation.trim();
    if (trimmed && !trimmed.startsWith("__")) {
      updateDeliveryLocationMutation.mutate(trimmed);
    } else {
      setIsEditingCustomDeliveryLocation(false);
    }
  };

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
    const trimmedName = editedName.trim();
    if (trimmedName && trimmedName !== pkg.name) {
      updateNameMutation.mutate(trimmedName);
    } else {
      setIsEditingName(false);
      setEditedName(pkg.name || "");
    }
  };

  const handleSavePO = () => {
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
    : (pkg.currentLocation || "Awaiting scan");

  const handleCopyTracking = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(pkg.trackingNumber).catch(() => {});
  };

  const showCopyButton = pkg.carrier === 'fedex' || pkg.carrier === 'ups' || pkg.carrier === 'amazon';

  // One CameraCapture for both the "Est. delivery" and the "Delivered" footer.
  const camera = (
    <CameraCapture
      packageId={pkg.id} variant="card" photoCount={pkg.photos?.length || 0}
      packageStatus={pkg.status}
      onProcess={() => {
        setSelectedLocation('locker');
        setCustomLocation('');
        setShowLocationDialog(true);
      }}
    />
  );
  // Small chips on the label / P.O. / location line share one look: a 24px pill inside a 32px tap target (UI-030),
  // with negative margins so the line stays 24px tall.
  const chipHit = "inline-flex h-8 min-h-0 -my-1 items-center rounded-md border-0 bg-transparent p-0 text-xs font-medium shadow-none hover:bg-transparent";
  const chipPill = "inline-flex h-6 items-center gap-1 rounded-md bg-surface-sunk px-1.5";

  return (
    <Card
      className={`hover-elevate active-elevate-2 cursor-pointer transition-all select-none rounded-xl border-transparent shadow-[0_1px_2px_rgba(0,0,0,0.05)] dark:border-border ${isSelected ? 'ring-2 ring-primary' : ''}`}
      onClick={handleClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onMouseDown={handleMouseDown}
      onMouseUp={handleTouchEnd}
      onMouseLeave={handleTouchEnd}
      data-package-card="true"
      data-testid={`card-package-${pkg.id}`}
    >
      <CardContent className="relative flex min-w-0 flex-col p-3">
        <ChevronRight className="absolute right-2.5 top-3.5 h-4 w-4 text-muted-foreground sm:hidden" />
        {/* Keep tracking numbers aligned below a two-line name, including during rename. */}
        <div className="flex items-start gap-2 pr-5 sm:pr-0">
          {onSelect && (
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => onSelect()}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              aria-label={`Select ${pkg.name || pkg.trackingNumber}`}
              disabled={actionsDisabled}
              className="hidden sm:block h-4 w-4 mt-[3px] shrink-0 accent-primary cursor-pointer"
              data-testid={`checkbox-package-${pkg.id}`}
            />
          )}
          <StatusIcon status={pkg.status} className="h-4 w-4 mt-[3px] shrink-0" />
          <div className="min-w-0 flex-1">
            {isEditingName ? (
              <div className="flex h-11 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                <div className="relative flex-1 min-w-0">
                  <Input
                    value={editedName}
                    onChange={(e) => setEditedName(e.target.value)}
                    className="h-7 text-sm font-semibold pr-7 w-full"
                    data-testid={`input-edit-name-${pkg.id}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveName();
                      if (e.key === 'Escape') {
                        setIsEditingName(false);
                        setEditedName(pkg.name || "");
                      }
                    }}
                    onBlur={() => {
                      setTimeout(() => {
                        handleSaveName();
                      }, 150);
                    }}
                    autoFocus
                  />
                  {editedName && (
                    <button
                      type="button"
                      className="absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 flex items-center justify-center text-muted-foreground hover:text-foreground"
                      data-tap="inline"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setEditedName("");
                      }}
                      data-testid={`button-clear-name-${pkg.id}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <Button size="icon" variant="ghost" className="h-8 w-8 flex-shrink-0" onClick={handleSaveName} disabled={updateNameMutation.isPending}>
                  <Check className="h-3 w-3" />
                </Button>
              </div>
            ) : (
              <div className="flex min-w-0 items-start gap-1">
                <h3 title={pkg.name || undefined} className="h-11 min-w-0 line-clamp-2 [overflow-wrap:anywhere] text-[15px] font-semibold leading-[22px] tracking-[-0.01em]" data-testid={`text-package-name-${pkg.id}`}>
                  {pkg.name || `${getCarrierLabel(pkg.carrier)} Package`}
                </h3>
                <button
                  className="-my-[5px] flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground transition-colors"
                  aria-label="Rename"
                  onClick={(e) => { e.stopPropagation(); setEditedName(pkg.name || ""); setIsEditingName(true); }}
                  data-testid={`button-edit-name-${pkg.id}`}
                >
                  <EditIcon />
                </button>
              </div>
            )}
            <div className="flex h-5 min-w-0 items-center gap-0.5">
              {(() => {
                const trackingUrl = getCarrierTrackingUrl(pkg.carrier, pkg.trackingNumber, pkg.amazonTrackingUrl);
                return trackingUrl ? (
                  <a
                    href={trackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(pkg.trackingNumber).catch(() => {});
                    }}
                    className="-my-1.5 flex h-8 min-w-0 items-center gap-1 font-mono text-[13px] leading-5 text-primary hover:underline"
                    data-testid={`link-tracking-${pkg.id}`}
                  >
                    <span className="truncate">{pkg.trackingNumber}</span>
                    <ExternalLink className="h-3 w-3 flex-shrink-0" />
                  </a>
                ) : (
                  <p className="truncate font-mono text-[13px] leading-5 text-muted-foreground" data-testid={`text-tracking-${pkg.id}`}>
                    {pkg.trackingNumber}
                  </p>
                );
              })()}
              {showCopyButton && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="-my-1.5 h-8 w-8 flex-shrink-0 text-muted-foreground"
                  aria-label="Copy tracking number"
                  onClick={handleCopyTracking}
                  data-testid={`button-copy-tracking-${pkg.id}`}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              )}
            </div>
          </div>
          {(onProcess || onDelete || onUnarchive) && (
            <div className="hidden sm:flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
              {pkg.status === 'processed' ? (
                onUnarchive && <Button size="sm" variant="outline" className="gap-1 px-2.5" onClick={onUnarchive} disabled={actionsDisabled} title="Mark as active">
                  <RotateCcw className="h-3.5 w-3.5" /> Active
                </Button>
              ) : pkg.status !== 'canceled' && onProcess && (
                <Button size="sm" variant="outline" className="gap-1 px-2.5" onClick={onProcess} disabled={actionsDisabled} title="Process package" data-testid={`button-process-package-${pkg.id}`}>
                  <CheckCheck className="h-3.5 w-3.5" /> Process
                </Button>
              )}
              {onDelete && (
                <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive hover:text-destructive" onClick={onDelete} disabled={actionsDisabled} aria-label={`Delete ${pkg.name || pkg.trackingNumber}`} title="Delete package" data-testid={`button-delete-package-${pkg.id}`}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Labels, P.O. and delivery location on one tight line. */}
        <div className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap py-1 [&>*]:shrink-0">
          {packageLabels.map((label) => (
            <LabelBadge key={label.id} label={label} size="sm" />
          ))}
          <Popover open={labelPopoverOpen} onOpenChange={(open) => {
            setLabelPopoverOpen(open);
            if (!open) {
              setShowNewLabelForm(false);
              setNewLabelName("");
            }
          }}>
            <PopoverTrigger asChild>
              {packageLabels.length === 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className={`${chipHit} text-muted-foreground`}
                  onClick={(e) => e.stopPropagation()}
                  data-testid={`button-add-label-${pkg.id}`}
                >
                  <span className={chipPill}>Add Label <Plus className="h-3 w-3" /></span>
                </Button>
              ) : (
                <Button
                  size="icon"
                  variant="ghost"
                  className="-my-1 h-8 w-8 flex-shrink-0 text-muted-foreground"
                  aria-label="Add label"
                  onClick={(e) => e.stopPropagation()}
                  data-testid={`button-add-label-${pkg.id}`}
                >
                  <Plus className="h-3 w-3" />
                </Button>
              )}
            </PopoverTrigger>
                  <PopoverContent className="w-48 p-2" align="start" onClick={(e) => e.stopPropagation()}>
                      {showNewLabelForm ? (
                        <div className="space-y-2">
                          <Input
                            placeholder="Label name"
                            value={newLabelName}
                            onChange={(e) => setNewLabelName(e.target.value)}
                            className="h-8 text-sm"
                            data-testid="input-new-label-name"
                            onClick={(e) => e.stopPropagation()}
                          />
                          <div className="flex flex-wrap gap-1">
                            {LABEL_COLORS.map((color) => (
                              <button
                                key={color}
                                type="button"
                                className={`h-5 w-5 rounded-full flex-shrink-0 ${newLabelColor === color ? 'ring-2 ring-offset-1 ring-foreground' : ''}`}
                                style={{ backgroundColor: color }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setNewLabelColor(color);
                                }}
                                data-testid={`button-color-${color.replace('#', '')}`}
                              />
                            ))}
                          </div>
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
                          {availableLabels.map((label) => (
                            <button
                              key={label.id}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover-elevate text-left"
                              onClick={(e) => {
                                e.stopPropagation();
                                addLabelMutation.mutate({ labelId: label.id, labelName: label.name });
                              }}
                              data-testid={`button-select-label-${label.id}`}
                            >
                              <div 
                                className="h-3 w-3 rounded-full flex-shrink-0" 
                                style={{ backgroundColor: label.color }} 
                              />
                              <span className="text-sm truncate">{label.name}</span>
                            </button>
                          ))}
                          <button
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover-elevate text-left border-t border-border mt-1 pt-2"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowNewLabelForm(true);
                            }}
                            data-testid="button-add-new-label"
                          >
                            <Plus className="h-3 w-3 text-muted-foreground" />
                            <span className="text-sm text-muted-foreground">Add new label</span>
                          </button>
                        </div>
                      )}
                    </PopoverContent>
          </Popover>
          {isEditingPO ? (
            <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
              <Input
                value={editedPO}
                onChange={(e) => setEditedPO(e.target.value)}
                placeholder="P.O. #"
                className="h-6 text-xs w-24"
                data-testid={`input-edit-po-${pkg.id}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSavePO();
                  if (e.key === 'Escape') {
                    setIsEditingPO(false);
                    setEditedPO(pkg.poNumber || "");
                  }
                }}
                onBlur={() => {
                  setTimeout(() => {
                    handleSavePO();
                  }, 150);
                }}
                autoFocus
              />
              <Button size="icon" variant="ghost" className="-my-1 h-8 w-8" onClick={handleSavePO} disabled={updatePOMutation.isPending}>
                <Check className="h-3 w-3" />
              </Button>
            </div>
          ) : pkg.poNumber ? (
            <button
              onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
              className={`${chipHit} cursor-pointer flex-shrink-0 text-foreground`}
              data-testid={`badge-po-${pkg.id}`}
            >
              <span className={chipPill}>
                <FileText className="h-3 w-3 text-muted-foreground" />
                <span className="max-w-32 truncate" title={pkg.poNumber}>{pkg.poNumber}</span>
                <EditIcon className="text-muted-foreground" />
              </span>
            </button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className={`${chipHit} flex-shrink-0 text-muted-foreground`}
              onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
              data-testid={`button-add-po-${pkg.id}`}
            >
              <span className={chipPill}>
                <FileText className="h-3 w-3" />
                Add P.O.
              </span>
            </Button>
          )}
          <div className="flex flex-shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
            {isEditingCustomDeliveryLocation ? (
              <>
              <Input
                value={customDeliveryLocation}
                onChange={(e) => setCustomDeliveryLocation(e.target.value)}
                placeholder="Custom location"
                className="h-6 w-28 text-xs"
                data-testid={`input-custom-delivery-location-${pkg.id}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSaveCustomDeliveryLocation();
                  if (e.key === "Escape") setIsEditingCustomDeliveryLocation(false);
                }}
                onBlur={() => setTimeout(handleSaveCustomDeliveryLocation, 150)}
                autoFocus
              />
              <Button
                size="icon"
                variant="ghost"
                className="-my-1 h-8 w-8"
                onClick={handleSaveCustomDeliveryLocation}
                disabled={updateDeliveryLocationMutation.isPending}
              >
                <Check className="h-3 w-3" />
              </Button>
              </>
            ) : (
              <Select
                value={
                  pkg.deliveryLocation
                    ? DELIVERY_LOCATION_PRESETS.includes(pkg.deliveryLocation)
                      ? pkg.deliveryLocation
                      : "__other__"
                    : ""
                }
                onValueChange={handleDeliveryLocationChange}
                disabled={updateDeliveryLocationMutation.isPending}
              >
                <SelectTrigger
                  className={`${chipHit} w-auto max-w-[145px] focus:ring-0 focus-visible:ring-2 [&>svg:last-child]:hidden [&>span]:!inline-flex ${pkg.deliveryLocation ? 'text-foreground' : 'text-muted-foreground'}`}
                  data-testid={`select-delivery-location-card-${pkg.id}`}
                >
                  <span className={`${chipPill} min-w-0 gap-0.5`}>
                    <span className="truncate">
                      <SelectValue placeholder="Add location">
                        {pkg.deliveryLocation || undefined}
                      </SelectValue>
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  {DELIVERY_LOCATION_PRESETS.map((location) => (
                    <SelectItem key={location} value={location}>{location}</SelectItem>
                  ))}
                  <SelectItem value="__other__">Other…</SelectItem>
                  {pkg.deliveryLocation && <SelectItem value="__none__">Clear</SelectItem>}
                </SelectContent>
              </Select>
            )}
          </div>
        </div>

        {/* Progress and status. */}
        <div className={`flex items-center justify-between gap-2`}>
          <ProgressTracker status={pkg.status} compact />
          <StatusSelector
            currentStatus={pkg.status}
            onStatusChange={handleStatusChange}
            disabled={updateStatusMutation.isPending}
          />
        </div>

        {/* Where it is, when it comes (or came), and the photo buttons. */}
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          {/* Two short lines, location then delivery, so a long delivery time never cuts the location off. */}
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="flex min-w-0 items-start gap-1">
              <MapPin className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span className="min-w-0 truncate" title={displayLocation} data-testid={`text-location-${pkg.id}`}>
                {displayLocation}
              </span>
            </p>
            {pkg.status === 'canceled' ? (
              <p className="truncate">Delivery canceled</p>
            ) : pkg.status !== 'delivered' ? (
              <p className="truncate">
                Est. delivery:{" "}
                <span className="font-medium text-foreground" data-testid={`text-eta-${pkg.id}`}>
                  {estimatedDelivery || "Pending"}
                </span>
              </p>
            ) : (
              <p className="truncate">
                Delivered:{" "}
                {deliveryTime ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="font-medium text-ok cursor-help" data-testid={`text-delivery-time-${pkg.id}`}>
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
          {camera}
        </div>
      </CardContent>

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
              <SelectTrigger data-testid="select-location">
                <SelectValue placeholder="Select location..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="locker">Locker</SelectItem>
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
