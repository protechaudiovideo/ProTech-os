import { LayoutRow } from '@/components/ui/layout-stack';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { PackageActionsDialog } from "./package-actions-dialog";
import { usePhotoDialog } from "../contexts/photo-dialog-context";
import { REVIEW_URL } from "./tracking-review";
import { packageActionTarget, packageTitle } from "../lib/package-title";
import { DeliveryLocationEditor } from "./delivery-location";
import { motionStyle } from "@/components/ds/motion";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
import type { ProcessedLocation, PackageWithLabels } from "@shared/schema/protrack";
import { Button } from "@/components/ui/button";
import { CarrierIcon, getCarrierLabel, getCarrierTrackingLink } from "@/pages/protrack-app/components/carrier-icon";
import { packageLocationText } from "../lib/package-location";
import { StatusSelector } from "@/pages/protrack-app/components/status-selector";
import { ProgressTracker } from "@/pages/protrack-app/components/progress-tracker";
import { PackageLabelSelector } from "@/pages/protrack-app/components/label-manager";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import { get } from "@/lib/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsPhone } from "@/components/ds/use-phone";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ChevronDown,
  ArrowLeft,
  Undo2,
  PackageOpen,
  Trash2,
  ExternalLink,
  Copy,
  Check,
  CheckCheck,
  X,
  CalendarIcon,
  RotateCcw,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Calendar } from "@/components/ui/calendar";
import type { Package, TrackingEvent, Label, PackageStatus } from "@shared/schema/protrack";
import {
  estimateCalendarDay, estimateFromCalendar, formatEstimatedDelivery,
  formatEventTimestamp, formatRelativeEST, getEasternToday,
} from "@/pages/protrack-app/lib/date-utils";
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CameraCapture, PhotoGallery } from "@/pages/protrack-app/components/camera-capture";

interface PackageDetailProps {
  pkg: PackageWithLabels | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Radix checks Escape before the inline form receives the key. Let the form
// cancel its own edit first, leaving the surrounding sheet or dialog open.
function keepDetailWhileEditing(event: KeyboardEvent) {
  if (event.target instanceof Element && event.target.closest("[data-package-field]")) event.preventDefault();
}

function DetailEditor({ field, label, value, onChange, onSave, onCancel, pending }: {
  field: "name" | "tracking" | "po";
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  pending: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      data-package-field=""
      className="flex min-w-0 items-center gap-1"
      onSubmit={event => {
        event.preventDefault();
        if (!pending) onSave();
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) onCancel();
      }}
    >
      <div className="relative min-w-0 flex-1">
        <Input
          ref={input}
          value={value}
          aria-label={label}
          placeholder={label}
          onChange={event => onChange(event.target.value)}
          autoFocus
          trailingIconInset
          data-testid={field === "name" ? "input-package-name" : `input-${field}-number`}
        />
        {value && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="muted" className="absolute right-0 top-0"
            aria-label={`Clear ${label}`}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              input.current?.focus();
              onChange("");
            }}
            data-testid={`button-clear-${field}`}
          >
            <X className="size-4" />
          </Button>
        )}
      </div>
      <Button
        type="submit"
        variant="ghost"
        size="icon"
        aria-label={`Save ${label}`}
        disabled={pending || (field === "tracking" && !value.trim())}
        onMouseDown={event => event.preventDefault()}
        data-testid={`button-save-${field}`}
      >
        <Check className="text-primary" />
      </Button>
    </form>
  );
}

function TimelineEvent({ event, expanded }: { event: TrackingEvent; expanded: boolean }) {
  return (
    <li className="group relative min-w-0 pl-4 pb-2 last:pb-1">
      <span aria-hidden className="absolute inset-y-0 left-1 top-2 border-l border-line group-last:hidden" />
      <span aria-hidden className="absolute left-0 top-1.5 size-2 rounded-full bg-ink-muted group-first:bg-primary" />
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="min-w-0">{packageLocationText(event.description)}</span>
        <span className="text-small tabular-nums text-ink-muted">{formatEventTimestamp(event.timestamp)}</span>
      </div>
      {expanded && event.location && (
        <p className="text-xs text-ink-muted">{packageLocationText(event.location)}</p>
      )}
    </li>
  );
}

function refreshPackageLists() {
  void queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
  void queryClient.invalidateQueries({ queryKey: ["/api/packages/returns"] });
  void queryClient.invalidateQueries({ queryKey: [REVIEW_URL] });
}

function PackageDetailContent({ pkg, onClose, mobile }: { pkg: PackageWithLabels; onClose: () => void; mobile: boolean }) {
  const jobsUrl = `/api/jobs/package/${encodeURIComponent(pkg.id)}/jobs`;
  const linked = useQuery<{ jobs: { id: string; name: string }[] }>({
    queryKey: [jobsUrl],
    queryFn: () => get(jobsUrl),
    enabled: !pkg.isReturn,
    staleTime: 0,
  });
  const [actionsOpen, setActionsOpen] = useState(false);
  const { isPhotoDialogOpen } = usePhotoDialog();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editedName, setEditedName] = useState(pkg.name || '');
  const [savedName, setSavedName] = useState<string | null>(null);
  const [hasManuallyRenamed, setHasManuallyRenamed] = useState(pkg.nameManuallyEdited ?? false);
  const [isEditingDelivery, setIsEditingDelivery] = useState(false);
  // Undefined uses the latest package. Null records an explicit clear while the list refreshes.
  const [savedEstimatedDelivery, setSavedEstimatedDelivery] = useState<Date | null>();
  const [isEditingPO, setIsEditingPO] = useState(false);
  const [editedPO, setEditedPO] = useState(pkg.poNumber || '');
  const [savedPO, setSavedPO] = useState<string | null>(null);
  const [isEditingTracking, setIsEditingTracking] = useState(false);
  const [editedTracking, setEditedTracking] = useState(pkg.trackingNumber);
  const [savedTracking, setSavedTracking] = useState<string | null>(null);
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [editedNotes, setEditedNotes] = useState(pkg.description || '');
  const [savedNotes, setSavedNotes] = useState<string | null>(null);
  const [showLocationDialog, setShowLocationDialog] = useState(false);
  const [editingStorage, setEditingStorage] = useState(false);
  const stored = pkg.processedLocation;
  const customStorage = stored && !['locker', 'on_site', 'van', "Ben's House"].includes(stored) ? stored : '';
  const [selectedLocation, setSelectedLocation] = useState('locker');
  const [customLocation, setCustomLocation] = useState('');
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [showAllEvents, setShowAllEvents] = useState(false);

  useEffect(() => {
    setShowAllEvents(false);
  }, [pkg.id]);

  useEffect(() => {
    setHasManuallyRenamed(pkg.nameManuallyEdited ?? false);
  }, [pkg.id, pkg.nameManuallyEdited]);

  const updateNameMutation = useMutation({
    mutationFn: async (newName: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { name: newName || null });
    },
    onSuccess: (_, newName) => {
      refreshPackageLists();
      setHasManuallyRenamed(true);
      setIsEditingName(false);
      setSavedName(newName || null);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update package name.",
        variant: "destructive",
      });
    },
  });

  const handleSaveName = () => {
    updateNameMutation.mutate(editedName.trim());
  };

  const handleCancelEdit = () => {
    setIsEditingName(false);
    setEditedName(pkg.name || '');
  };

  // Reset edit state when package changes
  useEffect(() => {
    setIsEditingName(false);
    setEditedName(pkg.name || '');
    setSavedName(null);
    setIsEditingDelivery(false);
    setIsEditingPO(false);
    setEditedPO(pkg.poNumber || '');
    setSavedPO(null);
    setIsEditingTracking(false);
    setEditedTracking(pkg.trackingNumber);
    setSavedTracking(null);
  }, [pkg.id, pkg.name, pkg.poNumber, pkg.trackingNumber]);

  useEffect(() => {
    setSavedEstimatedDelivery(undefined);
  }, [pkg.id, pkg.estimatedDelivery]);

  const updateEstimatedDeliveryMutation = useMutation({
    mutationFn: async (newDate: Date | null) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, {
        estimatedDelivery: newDate?.toISOString() ?? null,
      });
    },
    onSuccess: (_, newDate) => {
      refreshPackageLists();
      setIsEditingDelivery(false);
      setSavedEstimatedDelivery(newDate);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update estimated delivery.",
        variant: "destructive",
      });
    },
  });

  const updatePOMutation = useMutation({
    mutationFn: async (newPO: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { poNumber: newPO || null });
    },
    onSuccess: (_, newPO) => {
      refreshPackageLists();
      setIsEditingPO(false);
      setSavedPO(newPO || null);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update P.O. number.",
        variant: "destructive",
      });
    },
  });

  const handleSavePO = () => {
    updatePOMutation.mutate(editedPO.trim());
  };

  const handleCancelPOEdit = () => {
    setIsEditingPO(false);
    setEditedPO(pkg.poNumber || '');
  };

  const updateTrackingMutation = useMutation({
    mutationFn: async (newTracking: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { trackingNumber: newTracking });
    },
    onSuccess: (_, newTracking) => {
      refreshPackageLists();
      setIsEditingTracking(false);
      setSavedTracking(newTracking);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update tracking number.",
        variant: "destructive",
      });
    },
  });

  const handleSaveTracking = () => {
    const trimmed = editedTracking.trim();
    if (!trimmed) return;
    updateTrackingMutation.mutate(trimmed);
  };

  const handleCancelTrackingEdit = () => {
    setIsEditingTracking(false);
    setEditedTracking(savedTracking ?? pkg.trackingNumber);
  };

  const updateNotesMutation = useMutation({
    mutationFn: async (newNotes: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { description: newNotes || null });
    },
    onSuccess: (_, newNotes) => {
      refreshPackageLists();
      setIsEditingNotes(false);
      setSavedNotes(newNotes);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/login";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update notes.",
        variant: "destructive",
      });
    },
  });

  const handleSaveNotes = () => {
    updateNotesMutation.mutate(editedNotes.trim());
  };

  const handleCancelNotesEdit = () => {
    setIsEditingNotes(false);
    setEditedNotes(pkg.description || '');
  };

  const { data: events = [], isLoading: eventsLoading, isError: eventsError, refetch: retryEvents } = useQuery<TrackingEvent[]>({
    queryKey: ["/api/packages", pkg.id, "events"],
    enabled: !!pkg.id,
  });
  const newestEvents = [...events].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const visibleEvents = showAllEvents ? newestEvents : newestEvents.slice(0, 1);

  const { data: packageLabels = [], refetch: refetchLabels } = useQuery<Label[]>({
    queryKey: ["/api/packages", pkg.id, "labels"],
    enabled: !!pkg.id,
    initialData: pkg.labels || [],
    staleTime: 0,
  });

  // Fetch processor user info if package was processed
  const { data: processorUser } = useQuery<{ id: string; firstName: string | null; lastName: string | null; email: string }>({
    queryKey: ["/api/users", pkg.processedBy],
    enabled: !!pkg.processedBy,
  });

  const returnMutation = useMutation({
    mutationFn: async (isReturn: boolean) => {
      await apiRequest("POST", `/api/packages/${pkg.id}/return`, { isReturn });
    },
    onSuccess: (_d, isReturn) => {
      refreshPackageLists();
      void queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: isReturn ? "Moved to Returns" : "Back in Packages" });
      onClose();
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update package.", variant: "destructive" });
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ status, processedLocation }: { status: PackageStatus; processedLocation?: ProcessedLocation }) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}/status`, { status, processedLocation });
    },
    onSuccess: (_, { status: newStatus }) => {
      if (newStatus === 'processed') {
        toast({
          title: "Package processed",
          description: `${pkg.name || pkg.trackingNumber} has been marked as processed.`,
        });
      }
      refreshPackageLists();
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      if (newStatus === 'processed' || pkg.status === 'processed' || pkg.status === 'canceled') onClose();
    },
    onError: (error: Error) => {
      if (error.message.includes('PHOTOS_REQUIRED')) {
        toast({ title: "Photo required", description: "Add a photo before processing this package.", variant: "destructive" });
      } else {
        toast({ title: "Couldn’t update package status", variant: "destructive" });
      }
    },
  });

  const updateLocationMutation = useMutation({
    mutationFn: async (processedLocation: ProcessedLocation) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { processedLocation });
    },
    onSuccess: () => {
      toast({
        title: "Location updated",
        description: "Storage location has been updated.",
      });
      refreshPackageLists();
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "events"] });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update storage location",
        variant: "destructive",
      });
    },
  });

  const handleCopyTracking = () => {
    navigator.clipboard.writeText(savedTracking ?? pkg.trackingNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const estimatedDelivery = savedEstimatedDelivery === undefined ? pkg.estimatedDelivery : savedEstimatedDelivery;
  const selectedDay = estimateCalendarDay(estimatedDelivery);
  const today = getEasternToday();
  const displayTracking = savedTracking ?? pkg.trackingNumber;
  const displayName = packageTitle(pkg, savedName ?? pkg.name);
  const actionTarget = packageActionTarget(displayName, displayTracking);
  const trackingLink = getCarrierTrackingLink(pkg.carrier, displayTracking, pkg.amazonTrackingUrl);
  const notes = savedNotes ?? pkg.description ?? "";

  const lastUpdated = pkg.lastUpdated
    ? formatRelativeEST(pkg.lastUpdated)
    : "Unknown";

  const busy = updateStatusMutation.isPending || returnMutation.isPending;
  const canceled = pkg.status === "canceled";
  const processed = pkg.status === "processed";
  return (
    <>
      <div className="min-h-0 overflow-y-auto overscroll-contain" data-testid="detail-scroll">
        <section data-testid="package-detail-summary" data-tap-native className="min-w-0 text-sm [overflow-wrap:anywhere]">
          <header className="pb-2">
            <div className="pr-9">
              {isEditingName ? (
                <DetailEditor field="name" label="Package name" value={editedName} onChange={setEditedName}
                  onSave={handleSaveName} onCancel={handleCancelEdit} pending={updateNameMutation.isPending} />
              ) : (
                <LayoutRow space="tight" wrap={false}>
                  <h2 className="min-w-0 font-heading text-[17px] font-semibold leading-snug" data-testid="text-detail-name">
                    {displayName}
                  </h2>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly="always" tone="muted"
                    onClick={() => {
                      setEditedName(savedName ?? pkg.name ?? "");
                      setIsEditingName(true);
                    }}
                    aria-label="Edit package name"
                    data-testid="button-edit-name"
                  >
                    <EditIcon />
                  </Button>
                </LayoutRow>
              )}
            </div>
            {isEditingTracking ? (
              <DetailEditor field="tracking" label="Tracking number" value={editedTracking} onChange={setEditedTracking}
                onSave={handleSaveTracking} onCancel={handleCancelTrackingEdit} pending={updateTrackingMutation.isPending} />
            ) : (
              <div className="flex items-center text-muted-foreground">
                {trackingLink ? (
                  <a
                    {...trackingLink}
                    rel="noopener noreferrer"
                    onClick={() => navigator.clipboard.writeText(displayTracking).catch(() => {})}
                    className="flex min-w-0 items-center gap-1 font-mono text-[13px] text-primary hover:underline"
                    data-testid="link-detail-tracking"
                  >
                    {/* Give the text its own element so the touch rules do not treat this as an icon-only link. */}
                    <span className="min-w-0">{displayTracking}</span>
                    <ExternalLink className="size-3 shrink-0" />
                  </a>
                ) : (
                  <code className="break-all text-[13px]" data-testid="text-detail-tracking">{displayTracking}</code>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly="always" className="ml-1"
                  onClick={handleCopyTracking}
                  aria-label={copied ? "Copied" : "Copy tracking number"}
                  data-testid="button-copy-tracking"
                >
                  {copied ? <Check className="text-primary" /> : <Copy />}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly="always"
                  onClick={() => {
                    setEditedTracking(displayTracking);
                    setIsEditingTracking(true);
                  }}
                  aria-label="Edit tracking number"
                  data-testid="button-edit-tracking"
                >
                  <EditIcon />
                </Button>
              </div>
            )}
          </header>
          {linked.data?.jobs.map(job => (
            <a key={job.id} className="block break-words text-sm font-medium text-primary hover:underline"
              href={`/projects/${job.id}?tab=packages`}>View job · {job.name}</a>
          ))}

          <div className="rounded-xl bg-muted/50 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-medium">
                  <CarrierIcon carrier={pkg.carrier} className="size-4" />
                  {getCarrierLabel(pkg.carrier)}
                </div>
                <p className="text-xs text-muted-foreground">{pkg.lastUpdated ? `Updated ${lastUpdated}` : "No updates yet"}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <StatusSelector
                  packageName={actionTarget}
                  currentStatus={pkg.status}
                  onStatusChange={value => {
                    if (value === "processed") {
                      setSelectedLocation("locker");
                      setCustomLocation("");
                      setShowLocationDialog(true);
                    } else {
                      updateStatusMutation.mutate({ status: value });
                    }
                  }}
                  disabled={updateStatusMutation.isPending}
                />
                {["pending", "in_transit", "out_for_delivery", "delivered", "exception"].includes(pkg.status) && (
                  <ProgressTracker status={pkg.status} compact />
                )}
              </div>
            </div>
          </div>

          <div className="divide-y divide-border">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(7.5rem,40%)] gap-3 py-2">
              <div className={isEditingPO ? "col-span-2" : "min-w-0"}>
                <h3 className="mb-0.5 text-xs text-muted-foreground">P.O. number</h3>
                {isEditingPO ? (
                  <DetailEditor field="po" label="P.O. number" value={editedPO} onChange={setEditedPO}
                    onSave={handleSavePO} onCancel={handleCancelPOEdit} pending={updatePOMutation.isPending} />
                ) : (
                  <Button type="button" variant="ghost" size="inline"
                    onClick={() => {
                      setEditedPO(savedPO ?? pkg.poNumber ?? "");
                      setIsEditingPO(true);
                    }}
                    className="min-h-9 max-w-full text-left"
                    data-testid="button-edit-po"
                  >
                    <span>{savedPO ?? pkg.poNumber ?? "Add P.O."}</span>
                    <EditIcon className="text-muted-foreground" />
                  </Button>
                )}
              </div>
              {pkg.isReturn ? (
                <div className={isEditingPO ? "col-span-2" : "min-w-0"}>
                  <h3 className="mb-0.5 text-xs text-muted-foreground">Delivery location</h3>
                  <p className="flex min-h-9 items-center">{packageLocationText(pkg.deliveryLocation || "Not set")}</p>
                </div>
              ) : <DeliveryLocationEditor key={pkg.id} pkg={pkg} />}
            </div>
            {pkg.status !== "delivered" && (
              <div className="flex min-h-10 items-center justify-between gap-2">
                <h3 className="shrink-0 text-muted-foreground">Est. delivery</h3>
                <Popover open={isEditingDelivery} onOpenChange={setIsEditingDelivery}>
                  <PopoverTrigger asChild>
                    <Button surface="status" type="button"
                      className="min-h-control-standard gap-1.5 text-right"
                      data-testid="button-edit-delivery"
                    >
                      <span className="font-medium">
                        {formatEstimatedDelivery(estimatedDelivery, "full") ?? "Not set"}
                      </span>
                      <EditIcon className="text-muted-foreground" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent inset="none" className="w-auto" align="start">
                    <Calendar
                      mode="single"
                      today={today}
                      defaultMonth={selectedDay ?? today}
                      selected={selectedDay}
                      onSelect={(date) => {
                        if (date) updateEstimatedDeliveryMutation.mutate(estimateFromCalendar(date));
                      }}
                      disabled={{ before: today }}
                      initialFocus
                    />
                    {selectedDay && (
                      <div className="p-2 border-t">
                        <Button
                          variant="ghost"
                          size="sm"
                          tone="destructive" className="w-full"
                          onClick={() => updateEstimatedDeliveryMutation.mutate(null)}
                          disabled={updateEstimatedDeliveryMutation.isPending}
                          data-testid="button-clear-delivery"
                        >
                          Clear Date
                        </Button>
                      </div>
                    )}
                  </PopoverContent>
                </Popover>
              </div>
            )}
            {pkg.processedLocation && (
              <div className="flex min-h-10 items-center justify-between gap-2 py-1">
                <h3 className="shrink-0 text-muted-foreground">Stored at</h3>
                <Select
                  // The stored value and the Custom command must differ so it can be chosen again.
                  value={customStorage ? '__stored' : pkg.processedLocation}
                  onValueChange={(val) => {
                    if (val === '__custom') {
                      setEditingStorage(true);
                    } else {
                      updateLocationMutation.mutate(val);
                    }
                  }}
                  disabled={updateLocationMutation.isPending}
                >
                  <SelectTrigger aria-label="Storage location" density="compact" className="w-40 min-w-0" data-testid="select-storage-location">
                    <span>{getLocationLabel(pkg.processedLocation)}</span>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="locker">NextFab</SelectItem>
                    <SelectItem value="on_site">On-Site</SelectItem>
                    <SelectItem value="van">Van</SelectItem>
                    <SelectItem value="Ben's House">Ben's House</SelectItem>
                    <SelectItem value="__custom">Custom...</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            {pkg.processedBy && (
              <div className="flex min-h-10 items-center justify-between gap-2">
                <h3 className="shrink-0 text-muted-foreground">Processed by</h3>
                <p className="text-right" data-testid="text-processed-by">
                  {processorUser
                    ? (processorUser.firstName && processorUser.lastName
                        ? `${processorUser.firstName} ${processorUser.lastName}`
                        : processorUser.email)
                    : "Loading…"}
                </p>
              </div>
            )}
            <PackageLabelSelector
              packageId={pkg.id}
              packageLabels={packageLabels}
              packageCarrier={pkg.carrier}
              packageName={savedName ?? pkg.name ?? undefined}
              nameManuallyEdited={hasManuallyRenamed}
              onLabelsChange={() => refetchLabels()}
              onPackageNameChange={setSavedName}
            />
            {isEditingNotes ? (
              <div className="space-y-2 py-2" data-package-field=""
                onKeyDown={event => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    if (!updateNotesMutation.isPending) handleCancelNotesEdit();
                  }
                }}>
                <h3 className="text-muted-foreground">Notes</h3>
                <div className="space-y-2">
                  <Textarea
                    value={editedNotes}
                    onChange={(e) => setEditedNotes(e.target.value)}
                    aria-label="Notes" placeholder="Pickup, storage or delivery instructions…"
                    autoFocus
                    onFocus={event => event.currentTarget.closest("[data-package-field]")?.scrollIntoView({ block: "nearest" })}
                    data-testid="input-notes"
                  />
                  <div className="flex gap-2 justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleCancelNotesEdit}
                      data-testid="button-cancel-notes"
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleSaveNotes}
                      disabled={updateNotesMutation.isPending}
                      data-testid="button-save-notes"
                    >
                      {updateNotesMutation.isPending ? "Saving..." : "Save"}
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <Button surface="row"
                type="button"
                className="items-start justify-between gap-3"
                onClick={() => {
                  setEditedNotes(notes);
                  setIsEditingNotes(true);
                }}
                aria-label={notes ? `Edit notes, ${notes}` : "Edit notes"}
                data-testid="button-edit-notes"
              >
                <span className="shrink-0 self-start whitespace-nowrap py-3 text-ink-muted">Notes</span>
                <span className="flex min-w-0 items-baseline gap-2 py-3">
                  <span className="min-w-0 whitespace-pre-wrap text-left [overflow-wrap:anywhere]" data-testid="text-notes">{notes || "Add notes"}</span>
                  <EditIcon className="shrink-0 text-ink-muted" />
                </span>
              </Button>
            )}
            <div>
              <div className="flex min-h-11 items-center justify-between gap-2">
                <h3 className="text-muted-foreground">Photos{pkg.photos?.length ? ` (${pkg.photos.length})` : ""}</h3>
                <CameraCapture
                  showCamera={mobile}
                  packageId={pkg.id}
                  packageName={actionTarget}
                  packageStatus={pkg.status}
                  onProcess={() => {
                    setSelectedLocation("locker");
                    setCustomLocation("");
                    setShowLocationDialog(true);
                  }}
                />
              </div>
              {!!pkg.photos?.length && (
                <div className="overflow-x-auto pb-2 [&>div]:flex-nowrap [&>div>div]:shrink-0">
                  <PhotoGallery packageId={pkg.id} photos={pkg.photos} />
                </div>
              )}
            </div>
            <div className="pt-1">
              <div className="flex min-h-9 items-center justify-between gap-2">
                <h3 className="text-muted-foreground">Tracking history</h3>
                {eventsLoading ? (
                  <span className="text-xs text-muted-foreground">Loading…</span>
                ) : eventsError ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => void retryEvents()}>Retry history</Button>
                ) : !newestEvents.length ? (
                  <span className="text-xs text-muted-foreground">No events yet</span>
                ) : newestEvents.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowAllEvents(current => !current)}
                    aria-expanded={showAllEvents}
                    data-testid="button-toggle-tracking-history"
                  >
                    {showAllEvents ? "Show less" : `Show all (${newestEvents.length})`}
                    <ChevronDown aria-hidden className={showAllEvents ? "rotate-180" : undefined} />
                  </Button>
                )}
              </div>
              {!!visibleEvents.length && (
                <ol className="pt-2" aria-label="Tracking updates">
                  {visibleEvents.map(event => <TimelineEvent key={event.id} event={event} expanded={showAllEvents} />)}
                </ol>
              )}
            </div>
          </div>
        </section>

      </div>
      {!isPhotoDialogOpen && (
        <div className="protrack-portal @container flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-border pt-3" data-testid="detail-footer">
          <div className="flex items-center gap-1 @xs:gap-2">
            {/* At high text zoom the sheet's close button already provides the same action. */}
            {mobile && (
              <Button type="button" variant="ghost" size="icon" tone="muted" className="@max-2xs:hidden"
                onClick={onClose} aria-label={pkg.isReturn ? "Back to returns" : "Back to packages"}
                data-testid="button-detail-cancel">
                <ArrowLeft />
              </Button>
            )}
            {canceled || processed ? (
              <Button type="button" variant="secondary" disabled={busy}
                onClick={() => updateStatusMutation.mutate({ status: canceled ? "pending" : "delivered" })}
                data-testid={canceled ? "button-uncancel-package" : mobile ? "button-detail-mark-active" : "button-desktop-unarchive"}>
                <RotateCcw className="hidden @3xs:block" /> {canceled ? "Restore" : "Active"}
              </Button>
            ) : (
              <Button type="button" variant="default"
                disabled={busy} data-testid={mobile ? "button-detail-process" : "button-desktop-process"}
                onClick={() => {
                  setSelectedLocation("locker");
                  setCustomLocation("");
                  setShowLocationDialog(true);
                }}>
                <CheckCheck className="hidden @3xs:block" /> Process
              </Button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1 @xs:gap-2">
            <Button type="button" variant="ghost" inset="compact" aria-haspopup="dialog" disabled={busy}
              aria-label={pkg.isReturn ? "Move back to Packages" : "Return this item"}
              onClick={() => setConfirmReturn(true)} data-testid="button-toggle-return">
              {pkg.isReturn ? (
                <><PackageOpen className="hidden @xs:block" /> Move back</>
              ) : (
                <><Undo2 className="hidden @3xs:block" /> Return</>
              )}
            </Button>
            <span aria-hidden className="h-5 border-l border-line" />
            <Button type="button" variant="ghost" size="icon" tone="destructive"
              aria-label={`Package actions for ${actionTarget}`} title="Archive, order canceled or delete"
              data-testid={mobile ? "button-detail-delete" : "button-desktop-delete"} disabled={busy} aria-haspopup="dialog"
              onClick={() => setActionsOpen(true)}>
              <Trash2 />
            </Button>
          </div>
        </div>
      )}
      {actionsOpen && <PackageActionsDialog packages={[pkg]} onDismiss={() => setActionsOpen(false)}
        onComplete={() => { setActionsOpen(false); onClose(); }} />}

      <AlertDialog open={confirmReturn} onOpenChange={setConfirmReturn}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pkg.isReturn ? "Move back to Packages?" : "Return this item?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {pkg.isReturn
                ? `Move ${displayName} out of Returns and back to Packages.`
                : `Move ${displayName} to Returns for tracking. This won’t start a return with the vendor.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => returnMutation.mutate(!pkg.isReturn)}
              data-testid="button-confirm-return">
              {pkg.isReturn ? "Move back" : "Move to Returns"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Location Selection Dialog */}
      <TextActionDialog
        open={editingStorage} onOpenChange={setEditingStorage}
        title="Change storage location" label="Storage location" initialValue={customStorage}
        minLength={1} submitLabel="Save location"
        onConfirm={location => updateLocationMutation.mutate(location.trim())}
      />

      <AlertDialog open={showLocationDialog} onOpenChange={setShowLocationDialog}>
        <AlertDialogContent className="z-[200]" overlayClassName="z-[200]">
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where will this package be stored?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4 space-y-3">
            <Select value={selectedLocation} onValueChange={(val) => {
              setSelectedLocation(val);
              if (val !== '__custom') setCustomLocation('');
            }}>
              <SelectTrigger aria-label="Storage location" data-testid={mobile ? "select-process-location" : "select-location"}>
                <SelectValue placeholder="Select a location..." />
              </SelectTrigger>
              <SelectContent className="z-[300]">
                <SelectItem value="locker" data-testid="option-locker-mobile">NextFab</SelectItem>
                <SelectItem value="on_site" data-testid="option-on-site-mobile">On-Site</SelectItem>
                <SelectItem value="van" data-testid="option-van-mobile">Van</SelectItem>
                <SelectItem value="Ben's House" data-testid="option-bens-house-mobile">Ben's House</SelectItem>
                <SelectItem value="__custom" data-testid="option-custom-mobile">Custom...</SelectItem>
              </SelectContent>
            </Select>
            {selectedLocation === '__custom' && (
              <Input
                placeholder="Enter location..."
                value={customLocation}
                onChange={(e) => setCustomLocation(e.target.value)}
                aria-label="Custom storage location"
                data-testid="input-custom-location-mobile"
                autoFocus
              />
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-location-mobile">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const finalLocation = selectedLocation === '__custom' ? customLocation.trim() : selectedLocation;
                if (!finalLocation) {
                  toast({
                    title: "Location Required",
                    description: "Please select or enter where the package will be stored.",
                    variant: "destructive",
                  });
                  return;
                }
                setShowLocationDialog(false);
                updateStatusMutation.mutate({ status: 'processed', processedLocation: finalLocation });
              }}
              disabled={!selectedLocation || (selectedLocation === '__custom' && !customLocation.trim())}
              data-testid={mobile ? "button-process-location-confirm" : "button-confirm-process"}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </>
  );
}

function getLocationLabel(value: string): string {
  if (value === "on_site") return "On site";
  if (value === "van") return "Van";
  return packageLocationText(value);
}

export function PackageDetail({ pkg, open, onOpenChange }: PackageDetailProps) {
  const mobile = useIsPhone();
  const lastPkg = useRef<PackageWithLabels | null>(null);
  if (pkg) lastPkg.current = pkg;
  const item = pkg ?? lastPkg.current;
  if (!item) return null;
  const content = <PackageDetailContent key={item.id} pkg={item} mobile={mobile} onClose={() => onOpenChange(false)} />;

  if (!mobile) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[92dvh] max-w-lg flex-col gap-2 overflow-hidden" data-glass-off
          onEscapeKeyDown={keepDetailWhileEditing} onOpenAutoFocus={event => event.preventDefault()} aria-describedby={undefined}>
          <DialogHeader className="sr-only"><DialogTitle>Package details</DialogTitle></DialogHeader>
          {content}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
      {/* The filter menu can return focus to its trigger after the sheet opens. */}
      <SheetContent side="bottom" showOverlay={false} aria-describedby={undefined}
        onEscapeKeyDown={keepDetailWhileEditing}
        onFocusOutside={event => event.preventDefault()}
        onOpenAutoFocus={event => event.preventDefault()}
        className="flex max-h-[94dvh] flex-col gap-2 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {createPortal(
          <div aria-hidden data-covers-bar="" data-state={open ? "open" : "closed"} style={motionStyle("panel")}
            className="fixed inset-0 z-[49] bg-black/20 backdrop-blur-sm pt-motion-pair"
            onClick={() => onOpenChange(false)} />,
          document.body,
        )}
        <SheetHeader className="sr-only"><SheetTitle>Package details</SheetTitle></SheetHeader>
        {content}
      </SheetContent>
    </Sheet>
  );
}
