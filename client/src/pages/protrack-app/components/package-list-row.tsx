import { packageActionTarget, packageTitle } from "../lib/package-title";
import { DeliveryLocation } from "./delivery-location";
import { useState, useEffect } from "react";
import { Package, PackageWithLabels, PackageStatus, Label, ProcessedLocation } from "@shared/schema/protrack";
import { StatusBadge } from "@/pages/protrack-app/components/status-badge";
import { StatusSelector } from "@/pages/protrack-app/components/status-selector";
import { LabelBadge } from "@/pages/protrack-app/components/label-badge";
import { getCarrierLabel, amazonOrderNumber, getCarrierTrackingUrl } from "@/pages/protrack-app/components/carrier-icon";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatDeliveryTimestamp, formatRelativeEST, formatEstimatedDelivery } from "@/pages/protrack-app/lib/date-utils";
import { ChevronRight, Timer, Truck, CheckCircle2, AlertTriangle, HelpCircle, Archive, CheckCheck, Camera, FileText, Check, ExternalLink, Plus, Copy } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

const statusIconConfig: Record<PackageStatus, { icon: typeof Timer; colorClass: string }> = {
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


interface PackageListRowProps {
  pkg: PackageWithLabels;
  onClick?: () => void;
  isSelected?: boolean;
  isEditMode?: boolean;
  onSelect?: () => void;
}

export function PackageListRow({ pkg, onClick, isSelected = false, isEditMode = false, onSelect }: PackageListRowProps) {
  const { toast } = useToast();
  const [showLocationDialog, setShowLocationDialog] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState<string>("locker");
  const [isEditingPO, setIsEditingPO] = useState(false);
  const [editedPO, setEditedPO] = useState(pkg.poNumber || "");
  const [isEditingName, setIsEditingName] = useState(false);
  const [editedName, setEditedName] = useState(pkg.name || "");
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false);

  useEffect(() => {
    setIsEditingPO(false);
    setEditedPO(pkg.poNumber || "");
    setIsEditingName(false);
    setEditedName(pkg.name || "");
  }, [pkg.id]);

  const packageLabel = pkg.labels?.[0];

  const { data: allLabels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const addLabelMutation = useMutation({
    mutationFn: async ({ labelId }: { labelId: string }) => {
      await apiRequest("POST", `/api/packages/${pkg.id}/labels/${labelId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      setLabelPopoverOpen(false);
    },
    onError: (error) => {
      setLabelPopoverOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      toast({ title: "status" in error && error.status === 409 ? "This package already has a label" : "Failed to add label", variant: "destructive" });
    },
  });

  const config = statusIconConfig[pkg.status] || statusIconConfig.unknown;
  const StatusIcon = config.icon;

  const displayName = packageTitle(pkg);
  const actionTarget = packageActionTarget(displayName, pkg.trackingNumber);
  const orderOnly = pkg.carrier === "amazon" && amazonOrderNumber(pkg.trackingNumber);
  const carrierName = getCarrierLabel(pkg.carrier);
  const hasPhotos = (pkg.photos?.length || 0) > 0;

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

  const updateNameMutation = useMutation({
    mutationFn: async (newName: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name: newName || null });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setIsEditingName(false);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update name", variant: "destructive" });
      setEditedName(pkg.name || "");
    },
  });

  const handleSaveName = () => {
    const trimmedName = editedName.trim();
    if (trimmedName !== (pkg.name || "")) {
      updateNameMutation.mutate(trimmedName);
    } else {
      setIsEditingName(false);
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

  const handleStatusChange = (status: PackageStatus) => {
    if (status === 'processed') {
      setSelectedLocation('locker');
      setShowLocationDialog(true);
    } else {
      updateStatusMutation.mutate({ status });
    }
  };

  return (
    <>
      <div
        data-package-card
        className={`
          flex items-center gap-2.5 px-3 py-2 border-b border-border/70 last:border-b-0
          hover-elevate cursor-pointer transition-colors
          ${isSelected ? 'bg-primary/10' : 'bg-card'}
        `}
        onClick={(e) => {
          if (isEditMode && onSelect) {
            e.stopPropagation();
            onSelect();
          } else {
            onClick?.();
          }
        }}
        data-testid={`list-row-package-${pkg.id}`}
      >
        {onSelect && (
          <div className={isEditMode ? "" : "hidden sm:block"} onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onSelect()}
              aria-label={`Select ${displayName}`}
              data-testid={`checkbox-package-${pkg.id}`}
            />
          </div>
        )}

        {/* The badge says the status; on phones the name gets the room instead of this icon. */}
        <div className="hidden flex-shrink-0 sm:block">
          <StatusIcon className={`h-4 w-4 ${config.colorClass}`} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-h-8 min-w-0 items-start gap-1">
            {isEditingName ? (
              <div className="flex min-w-0 flex-1 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                <Input
                  value={editedName}
                  onChange={(e) => setEditedName(e.target.value)}
                  placeholder="Package name"
                  className="h-6 min-w-0 flex-1"
                  aria-label="Package name"
                  data-testid={`input-edit-name-${pkg.id}`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveName();
                    if (e.key === 'Escape') {
                      setIsEditingName(false);
                      setEditedName(pkg.name || "");
                    }
                  }}
                  onBlur={() => {
                    setTimeout(() => handleSaveName(), 150);
                  }}
                  autoFocus
                />
                <Button size="icon" variant="ghost" className="-my-1.5 size-8 shrink-0" aria-label={`Save name for ${actionTarget}`} onClick={handleSaveName} disabled={updateNameMutation.isPending} data-testid={`button-save-name-${pkg.id}`}>
                  <Check className="h-3 w-3" />
                </Button>
              </div>
            ) : (
              <>
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="flex min-w-0 items-start text-left text-[15px] font-semibold leading-5 tracking-[-0.01em] hover:underline sm:max-w-[200px] md:max-w-[350px] lg:max-w-[500px]"
                      onClick={e => e.stopPropagation()} aria-label={'Show full package name: ' + displayName} title={displayName}>
                      <span className="line-clamp-2 [overflow-wrap:anywhere]" data-testid={`text-package-name-${pkg.id}`}>{displayName}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" onClick={e => e.stopPropagation()} className="max-w-[85vw] text-sm [overflow-wrap:anywhere]">{displayName}</PopoverContent>
                </Popover>
                {hasPhotos && <Camera className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                <button
                  className="-my-1.5 ml-auto flex h-8 w-8 flex-shrink-0 items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                  aria-label="Rename"
                  onClick={(e) => { e.stopPropagation(); setEditedName(pkg.name || ""); setIsEditingName(true); }}
                  data-testid={`button-edit-name-${pkg.id}`}
                >
                  <EditIcon />
                </button>
              </>
            )}
          </div>
          {/* UI-021: on phones the tracking number stays on one line (ellipsis, full number on hover/long-press and the copy button). */}
          <div className="flex min-w-0 items-center gap-1 text-xs leading-5 text-muted-foreground" data-testid={`row-tracking-${pkg.id}`}>
            <span className="shrink-0">{carrierName}</span>
            <span className="shrink-0 text-border">&bull;</span>
            {(() => {
              const trackingUrl = getCarrierTrackingUrl(pkg.carrier, pkg.trackingNumber, pkg.amazonTrackingUrl);
              return trackingUrl ? (
                <a
                  href={trackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!orderOnly) navigator.clipboard.writeText(pkg.trackingNumber).catch(() => {});
                  }}
                  className="-my-1.5 inline-flex h-8 min-w-0 items-center gap-1 font-mono text-primary hover:underline"
                  title={orderOnly ? "View Amazon order" : pkg.trackingNumber}
                  data-testid={`link-tracking-${pkg.id}`}
                >
                  <span className={orderOnly ? "truncate font-sans" : "truncate"}>{orderOnly ? "View order" : pkg.trackingNumber}</span>
                  <ExternalLink className="h-3 w-3 flex-shrink-0" />
                </a>
              ) : (
                <span className="min-w-0 truncate font-mono" title={pkg.trackingNumber}>{pkg.trackingNumber}</span>
              );
            })()}
            {!orderOnly && <Button
              variant="ghost"
              size="icon"
              className="-my-1.5 ml-auto h-8 w-8 flex-shrink-0 text-muted-foreground"
              aria-label="Copy tracking number"
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard.writeText(pkg.trackingNumber).then(() => {
                  toast({ title: "Copied", description: "Tracking number copied" });
                }).catch(() => {});
              }}
              data-testid={`button-copy-tracking-${pkg.id}`}
            >
              <Copy className="h-3 w-3" />
            </Button>}
          </div>
        </div>

        <div className="hidden @min-[36rem]:flex items-center justify-start shrink-0 w-[132px]">
          {isEditingPO ? (
            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <Input
                value={editedPO}
                onChange={(e) => setEditedPO(e.target.value)}
                placeholder="P.O. #"
                className="h-6 w-24"
                aria-label="Purchase order number"
                data-testid={`input-edit-po-${pkg.id}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSavePO();
                  if (e.key === 'Escape') {
                    setIsEditingPO(false);
                    setEditedPO(pkg.poNumber || "");
                  }
                }}
                onBlur={() => {
                  setTimeout(() => handleSavePO(), 150);
                }}
                autoFocus
              />
              <Button size="icon" variant="ghost" className="h-5 w-5" aria-label={`Save purchase order number for ${actionTarget}`}
                onClick={handleSavePO} disabled={updatePOMutation.isPending}>
                <Check className="h-3 w-3" />
              </Button>
            </div>
          ) : pkg.poNumber ? (
            <button
              onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
              className="w-full min-w-0 cursor-pointer"
              data-testid={`badge-po-${pkg.id}`}
            >
              <Badge variant="outline" className="h-5 w-full justify-start gap-1 whitespace-nowrap">
                <FileText className="h-3 w-3" />
                <span className="truncate" title={pkg.poNumber}>{pkg.poNumber}</span>
                <EditIcon className="ml-auto shrink-0" />
              </Badge>
            </button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="h-5 px-1.5 text-xs text-muted-foreground flex-shrink-0"
              onClick={(e) => { e.stopPropagation(); setIsEditingPO(true); }}
              data-testid={`button-add-po-${pkg.id}`}
            >
              <FileText className="h-3 w-3 mr-0.5" />
              Add P.O.
            </Button>
          )}
        </div>

        <div className="hidden @min-[46rem]:flex items-center justify-center flex-shrink-0 w-[140px]">
          {packageLabel ? (
            <LabelBadge label={packageLabel} size="sm" className="w-full justify-center" />
          ) : (
            <Popover open={labelPopoverOpen} onOpenChange={setLabelPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 px-1.5 text-xs text-muted-foreground"
                  onClick={(e) => e.stopPropagation()}
                  disabled={addLabelMutation.isPending}
                  data-testid={`button-add-label-list-${pkg.id}`}
                >
                  <Plus className="h-3 w-3 mr-0.5" />
                  Add Label
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-48 p-2" align="start" onClick={(e) => e.stopPropagation()}>
                <div className="space-y-1">
                  {allLabels.map((label) => (
                    <button
                      key={label.id}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover-elevate text-left"
                      onClick={(e) => {
                        e.stopPropagation();
                        addLabelMutation.mutate({ labelId: label.id });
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
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>

        <div className="hidden @min-[53rem]:flex items-center justify-center flex-shrink-0 w-[100px]">
          {pkg.status === "delivered" ? (
            <span className="text-xs text-muted-foreground text-center">
              {formatDeliveryTimestamp(pkg.actualDelivery)?.label ?? "Time unavailable"}
            </span>
          ) : pkg.estimatedDelivery ? (
            <span className="text-xs text-muted-foreground text-center">
              {formatEstimatedDelivery(pkg.estimatedDelivery)}
            </span>
          ) : pkg.lastUpdated ? (
            <span className="text-xs text-muted-foreground text-center">
              {formatRelativeEST(pkg.lastUpdated)}
            </span>
          ) : null}
        </div>

        {/* A consistent width keeps the adjacent edit and copy buttons aligned across rows. */}
        <div className="flex w-24 shrink-0 flex-col items-end gap-2 @min-[28rem]:w-[140px] [&>div]:max-w-full [&_[role=combobox]]:max-w-full">
          <DeliveryLocation pkg={pkg} view="list" />
          <StatusSelector
            className="max-w-full"
            badgeClassName="!h-auto min-h-5 !shrink !whitespace-normal py-0.5 !leading-3"
            currentStatus={pkg.status}
            onStatusChange={handleStatusChange}
            disabled={updateStatusMutation.isPending}
          />
        </div>

        <ChevronRight className="-ml-1 h-4 w-4 text-muted-foreground/70 flex-shrink-0" />
      </div>

      <AlertDialog open={showLocationDialog} onOpenChange={setShowLocationDialog}>
        <AlertDialogContent onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where is this package being stored?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Select value={selectedLocation} onValueChange={setSelectedLocation}>
            <SelectTrigger aria-label="Storage location" data-testid="select-location">
              <SelectValue placeholder="Select location..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="locker">NextFab</SelectItem>
              <SelectItem value="on_site">On-Site</SelectItem>
              <SelectItem value="van">Van</SelectItem>
              <SelectItem value="Ben's House">Ben's House</SelectItem>
            </SelectContent>
          </Select>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-location">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!selectedLocation}
              onClick={() => {
                updateStatusMutation.mutate({ 
                  status: 'processed', 
                  processedLocation: selectedLocation as ProcessedLocation 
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
    </>
  );
}
