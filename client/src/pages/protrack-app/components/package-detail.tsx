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
import { DELIVERY_LOCATION_PRESETS } from "@/pages/protrack-app/components/package-list-row";
import type { ProcessedLocation, PackageWithLabels } from "@shared/schema/protrack";
import { Button } from "@/components/ui/button";
import { CarrierIcon, getCarrierLabel, getCarrierTrackingUrl } from "@/pages/protrack-app/components/carrier-icon";
import { StatusBadge } from "@/pages/protrack-app/components/status-badge";
import { StatusSelector } from "@/pages/protrack-app/components/status-selector";
import { ProgressTracker } from "@/pages/protrack-app/components/progress-tracker";
import { PackageLabelSelector } from "@/pages/protrack-app/components/label-manager";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsMobile } from "@/pages/protrack-app/hooks/use-mobile";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { 
  MapPin, 
  Clock, 
  Archive, 
  Trash2, 
  ExternalLink,
  Copy,
  Check,
  CheckCheck,
  Tags,
  X,
  CalendarIcon,
  FileText,
  RotateCcw,
  Undo2,
  Ban
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Calendar } from "@/components/ui/calendar";
import type { Package, TrackingEvent, Label, PackageStatus } from "@shared/schema/protrack";
import { formatRelativeEST, formatEstimatedDeliveryFull, formatEventTimestamp } from "@/pages/protrack-app/lib/date-utils";
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CameraCapture, PhotoGallery } from "@/pages/protrack-app/components/camera-capture";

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


interface PackageDetailProps {
  mobileActions?: React.ReactNode;
  pkg: PackageWithLabels | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMutationStateChange?: (isPending: boolean) => void;
}

function TimelineEvent({ event, isLast }: { event: TrackingEvent; isLast?: boolean }) {
  const formattedTime = formatEventTimestamp(event.timestamp);

  return (
    <div className="flex gap-4">
      <div className="flex flex-col items-center">
        <div className="h-3 w-3 rounded-full bg-primary" />
        {!isLast && <div className="w-0.5 flex-1 bg-border" />}
      </div>
      <div className={isLast ? "flex-1" : "pb-6 flex-1"}>
        <p className="font-medium text-sm">{event.description}</p>
        <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-muted-foreground">
          {event.location && (
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {event.location}
            </span>
          )}
          <span className="flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {formattedTime}
          </span>
        </div>
      </div>
    </div>
  );
}

function PackageDetailContent({ pkg, onClose, onMutationStateChange, hideDesktopButtons }: { pkg: PackageWithLabels; onClose: () => void; onMutationStateChange?: (isPending: boolean) => void; hideDesktopButtons?: boolean }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editedName, setEditedName] = useState(pkg.name || '');
  const [savedName, setSavedName] = useState<string | null>(null);
  const [hasManuallyRenamed, setHasManuallyRenamed] = useState(pkg.nameManuallyEdited ?? false);
  const [isEditingDelivery, setIsEditingDelivery] = useState(false);
  const [savedEstimatedDelivery, setSavedEstimatedDelivery] = useState<Date | null>(null);
  const [isEditingPO, setIsEditingPO] = useState(false);
  const [editedPO, setEditedPO] = useState(pkg.poNumber || '');
  const [isEditingDeliveryLocation, setIsEditingDeliveryLocation] = useState(false);
  const [deliveryCustomLocation, setDeliveryCustomLocation] = useState('');
  const [savedPO, setSavedPO] = useState<string | null>(null);
  const [isEditingTracking, setIsEditingTracking] = useState(false);
  const [editedTracking, setEditedTracking] = useState(pkg.trackingNumber);
  const [savedTracking, setSavedTracking] = useState<string | null>(null);
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [editedNotes, setEditedNotes] = useState(pkg.description || '');
  const [savedNotes, setSavedNotes] = useState<string | null>(null);
  const [showLocationDialog, setShowLocationDialog] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState('locker');
  const [customLocation, setCustomLocation] = useState('');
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
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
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
    setSavedEstimatedDelivery(null);
    setIsEditingPO(false);
    setEditedPO(pkg.poNumber || '');
    setSavedPO(null);
    setIsEditingTracking(false);
    setEditedTracking(pkg.trackingNumber);
    setSavedTracking(null);
    setIsEditingDeliveryLocation(false);
    setDeliveryCustomLocation('');
  }, [pkg.id, pkg.name, pkg.poNumber, pkg.trackingNumber]);

  const updateEstimatedDeliveryMutation = useMutation({
    mutationFn: async (newDate: Date | null) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { 
        estimatedDelivery: newDate ? newDate.toISOString() : null 
      });
    },
    onSuccess: (_, newDate) => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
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
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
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

  const updateDeliveryLocationMutation = useMutation({
    mutationFn: async (deliveryLocation: string | null) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { deliveryLocation });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setIsEditingDeliveryLocation(false);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update delivery location.",
        variant: "destructive",
      });
    },
  });

  const handleDeliveryLocationChange = (value: string) => {
    if (value === "__other__") {
      setDeliveryCustomLocation(
        pkg.deliveryLocation && !DELIVERY_LOCATION_PRESETS.includes(pkg.deliveryLocation)
          ? pkg.deliveryLocation
          : ""
      );
      setIsEditingDeliveryLocation(true);
    } else if (value === "__none__") {
      setIsEditingDeliveryLocation(false);
      updateDeliveryLocationMutation.mutate(null);
    } else {
      setIsEditingDeliveryLocation(false);
      updateDeliveryLocationMutation.mutate(value);
    }
  };

  const handleSaveDeliveryCustomLocation = () => {
    const trimmed = deliveryCustomLocation.trim();
    if (trimmed && !trimmed.startsWith("__")) {
      updateDeliveryLocationMutation.mutate(trimmed);
    } else {
      setIsEditingDeliveryLocation(false);
    }
  };

  const updateTrackingMutation = useMutation({
    mutationFn: async (newTracking: string) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { trackingNumber: newTracking });
    },
    onSuccess: (_, newTracking) => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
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
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      setIsEditingNotes(false);
      setSavedNotes(newNotes || null);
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

  const { data: events = [], isLoading: eventsLoading } = useQuery<TrackingEvent[]>({
    queryKey: ["/api/packages", pkg.id, "events"],
    enabled: !!pkg.id,
  });
  const newestEvents = [...events].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const visibleEvents = showAllEvents ? newestEvents : newestEvents.slice(0, 2);

  const { data: packageLabels = [], refetch: refetchLabels } = useQuery<Label[]>({
    queryKey: ["/api/packages", pkg.id, "labels"],
    enabled: !!pkg.id,
    initialData: pkg.labels || [],
  });

  // Fetch processor user info if package was processed
  const { data: processorUser } = useQuery<{ id: string; firstName: string | null; lastName: string | null; email: string }>({
    queryKey: ["/api/users", pkg.processedBy],
    enabled: !!pkg.processedBy,
  });

  const archiveMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}`, { isArchived: !pkg.isArchived });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      onClose();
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
      
      // Handle photos required error
      if (error.message.includes('PHOTOS_REQUIRED')) {
        toast({
          title: "Photo required",
          description: "Please take at least 1 photo before marking this package as picked up.",
          variant: "destructive",
        });
        return;
      }
      
      toast({
        title: "Error",
        description: "Failed to update package.",
        variant: "destructive",
      });
    },
  });

  const returnMutation = useMutation({
    mutationFn: async (isReturn: boolean) => {
      await apiRequest("POST", `/api/packages/${pkg.id}/return`, { isReturn });
    },
    onSuccess: (_d, isReturn) => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      toast({ title: isReturn ? "Moved to Returns" : "Back in Packages" });
      onClose();
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update package.", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/packages/${pkg.id}`);
    },
    onMutate: () => {
      onMutationStateChange?.(true);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      onClose();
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
        description: "Failed to delete package.",
        variant: "destructive",
      });
    },
    onSettled: () => {
      onMutationStateChange?.(false);
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ status, processedLocation }: { status: PackageStatus; processedLocation?: ProcessedLocation }) => {
      await apiRequest("PATCH", `/api/packages/${pkg.id}/status`, { status, processedLocation });
    },
    onMutate: () => {
      onMutationStateChange?.(true);
    },
    onSuccess: (_, { status: newStatus }) => {
      if (newStatus === 'processed') {
        toast({
          title: "Package processed",
          description: `${pkg.name || pkg.trackingNumber} has been marked as processed.`,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/packages", pkg.id, "events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      if (newStatus === 'processed') {
        onClose();
      }
    },
    onSettled: () => {
      onMutationStateChange?.(false);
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
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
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

  const statusMutationErrorHandler = useMutation({
    mutationFn: async () => {},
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
      
      // Handle photos required error
      if (error.message.includes('PHOTOS_REQUIRED') || error.message.includes('photos required')) {
        toast({
          title: "Photos required",
          description: "Please take at least 1 photo before marking this package as processed.",
          variant: "destructive",
        });
        return;
      }
      
      toast({
        title: "Error",
        description: "Failed to update package status.",
        variant: "destructive",
      });
    },
    onSettled: () => {
      // Notify parent that mutation is complete
      onMutationStateChange?.(false);
    },
  });

  const handleCopyTracking = () => {
    navigator.clipboard.writeText(savedTracking ?? pkg.trackingNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Show estimated delivery if it exists (carrier APIs provide accurate dates)
  // Format in EST timezone
  const estimatedDelivery = formatEstimatedDeliveryFull(pkg.estimatedDelivery);

  const lastUpdated = pkg.lastUpdated
    ? formatRelativeEST(pkg.lastUpdated)
    : "Unknown";

  return (
    <div className="space-y-6 sm:space-y-4">
      {/* Desktop actions for uses outside the desktop modal. */}
      {!hideDesktopButtons && <div className="hidden sm:flex gap-3 justify-end">
        {pkg.status === 'processed' ? (
          <Button
            type="button"
            variant="secondary"
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onMutationStateChange?.(true);
              updateStatusMutation.mutate({ status: 'delivered' });
            }}
            disabled={updateStatusMutation.isPending}
            data-testid="button-desktop-unarchive"
            className="gap-1.5"
          >
            <RotateCcw className="h-4 w-4" />
            Mark Active
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setSelectedLocation('locker');
              setCustomLocation('');
              setShowLocationDialog(true);
            }}
            disabled={updateStatusMutation.isPending}
            data-testid="button-desktop-process"
            className="gap-1.5"
          >
            <CheckCheck className="h-4 w-4" />
            Process
          </Button>
        )}
        <Button
          type="button"
          variant="destructive"
          size="icon"
          title="Delete package"
          aria-label="Delete package"
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            if (confirm('Delete this package? This cannot be undone.')) {
              deleteMutation.mutate();
            }
          }}
          disabled={deleteMutation.isPending}
          data-testid="button-desktop-delete"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>}
      {/* Header section - stacks on mobile */}
      <div className="flex flex-col gap-4">
        {/* Top row: icon, name with tracking number below, and status on right */}
        <div className="flex items-start gap-3">
          <div className="h-12 w-12 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
            <CarrierIcon carrier={pkg.carrier} className="h-6 w-6" />
          </div>
          <div className="flex-1 min-w-0">
            {isEditingName ? (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[120px]">
                  <Input
                    value={editedName}
                    onChange={(e) => setEditedName(e.target.value)}
                    placeholder="Package name"
                    className="h-8 text-base font-semibold pr-8 w-full"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveName();
                      if (e.key === 'Escape') handleCancelEdit();
                    }}
                    onBlur={() => {
                      setTimeout(() => {
                        handleCancelEdit();
                      }, 150);
                    }}
                    data-testid="input-package-name"
                  />
                  {editedName && (
                    <button 
                      type="button"
                      className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setEditedName("");
                      }}
                      data-testid="button-clear-name"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <Button 
                  variant="ghost" 
                  size="icon" 
                  onClick={handleSaveName}
                  disabled={updateNameMutation.isPending}
                  data-testid="button-save-name"
                >
                  <Check className="h-4 w-4 text-green-600" />
                </Button>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="min-w-0 break-words font-heading font-semibold text-lg" data-testid="text-detail-name">
                    {savedName !== null ? (savedName || `${getCarrierLabel(pkg.carrier)} Package`) : (pkg.name || `${getCarrierLabel(pkg.carrier)} Package`)}
                  </h2>
                  <Button 
                    variant="ghost" 
                    size="icon" 
                    className="h-6 w-6 flex-shrink-0" 
                    onClick={() => {
                      setEditedName(savedName ?? pkg.name ?? '');
                      setIsEditingName(true);
                    }}
                    aria-label="Edit package name"
                    data-testid="button-edit-name"
                  >
                    <EditIcon />
                  </Button>
                </div>
                {/* Tracking number */}
                {isEditingTracking ? (
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-[120px]">
                      <Input
                        value={editedTracking}
                        onChange={(e) => setEditedTracking(e.target.value)}
                        placeholder="Tracking number"
                        className="h-7 text-sm font-mono pr-8 w-full"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveTracking();
                          if (e.key === 'Escape') handleCancelTrackingEdit();
                        }}
                        onBlur={() => {
                          setTimeout(() => handleCancelTrackingEdit(), 150);
                        }}
                        data-testid="input-tracking-number"
                      />
                      {editedTracking && (
                        <button
                          type="button"
                          className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setEditedTracking("");
                          }}
                          data-testid="button-clear-tracking"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSaveTracking();
                      }}
                      disabled={updateTrackingMutation.isPending}
                      data-testid="button-save-tracking"
                    >
                      <Check className="h-3 w-3 text-green-600" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    {(() => {
                      const displayTracking = savedTracking ?? pkg.trackingNumber;
                      const trackingUrl = getCarrierTrackingUrl(pkg.carrier, displayTracking, pkg.amazonTrackingUrl);
                      return trackingUrl ? (
                        <a
                          href={trackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            navigator.clipboard.writeText(displayTracking).catch(() => {});
                          }}
                          className="text-sm text-primary font-mono flex items-center gap-1 hover:underline break-all"
                          data-testid="link-detail-tracking"
                        >
                          {displayTracking}
                          <ExternalLink className="h-3 w-3 flex-shrink-0" />
                        </a>
                      ) : (
                        <code className="text-sm text-muted-foreground font-mono break-all" data-testid="text-detail-tracking">
                          {displayTracking}
                        </code>
                      );
                    })()}
                    <Button 
                      variant="ghost" 
                      size="icon" 
                      className="h-5 w-5 flex-shrink-0" 
                      onClick={handleCopyTracking}
                      data-testid="button-copy-tracking"
                    >
                      {copied ? (
                        <Check className="h-3 w-3 text-green-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5 flex-shrink-0"
                      onClick={() => {
                        setEditedTracking(savedTracking ?? pkg.trackingNumber);
                        setIsEditingTracking(true);
                      }}
                      aria-label="Edit tracking number"
                      data-testid="button-edit-tracking"
                    >
                      <EditIcon />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <ProgressTracker status={pkg.status} />

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 sm:gap-y-2 text-sm">
        <div>
          <p className="text-muted-foreground">Carrier</p>
          <p className="font-medium">{getCarrierLabel(pkg.carrier)}</p>
        </div>
        <div>
          <p className="text-muted-foreground">Last Updated</p>
          <p className="font-medium">{lastUpdated}</p>
        </div>
        {pkg.processedLocation && (
          <div>
            <p className="text-muted-foreground">Storage Location</p>
            <div className="mt-1">
              <Select 
                value={['locker', 'on_site', 'van', "Ben's House"].includes(pkg.processedLocation) ? pkg.processedLocation : '__custom'}
                onValueChange={(val) => {
                  if (val === '__custom') {
                    const loc = prompt('Enter storage location:');
                    if (loc && loc.trim()) {
                      updateLocationMutation.mutate(loc.trim());
                    }
                  } else {
                    updateLocationMutation.mutate(val);
                  }
                }}
                disabled={updateLocationMutation.isPending}
              >
                <SelectTrigger className="w-[160px] h-8" data-testid="select-storage-location">
                  <span>{getLocationLabel(pkg.processedLocation)}</span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="locker">Locker</SelectItem>
                  <SelectItem value="on_site">On-Site</SelectItem>
                  <SelectItem value="van">Van</SelectItem>
                  <SelectItem value="Ben's House">Ben's House</SelectItem>
                  <SelectItem value="__custom">Custom...</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        {pkg.processedBy && (
          <div>
            <p className="text-muted-foreground">Processed By</p>
            <p className="font-medium" data-testid="text-processed-by">
              {processorUser 
                ? (processorUser.firstName && processorUser.lastName 
                    ? `${processorUser.firstName} ${processorUser.lastName}` 
                    : processorUser.email)
                : 'Loading...'}
            </p>
          </div>
        )}
        {pkg.currentLocation && pkg.carrier !== 'amazon' && (
          <div>
            <p className="text-muted-foreground">Current Location</p>
            <p className="font-medium">{pkg.currentLocation}</p>
          </div>
        )}
        {pkg.status !== 'delivered' && (
          <div>
            <p className="text-muted-foreground">Est. Delivery</p>
            <div className="flex items-center gap-1 mt-1">
              <Popover open={isEditingDelivery} onOpenChange={setIsEditingDelivery}>
                <PopoverTrigger asChild>
                  <button 
                    className="inline-flex items-center gap-1 cursor-pointer text-left"
                    data-testid="button-edit-delivery"
                  >
                    <span className="font-medium">
                      {savedEstimatedDelivery 
                        ? formatEstimatedDeliveryFull(savedEstimatedDelivery)
                        : (estimatedDelivery || "Not set")}
                    </span>
                    <EditIcon className="text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={savedEstimatedDelivery || (pkg.estimatedDelivery ? new Date(pkg.estimatedDelivery) : undefined)}
                    onSelect={(date) => {
                      if (date) {
                        updateEstimatedDeliveryMutation.mutate(date);
                      }
                    }}
                    disabled={(date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
                    initialFocus
                  />
                  {(savedEstimatedDelivery || pkg.estimatedDelivery) && (
                    <div className="p-2 border-t">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full text-destructive"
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
          </div>
        )}
      </div>

      {/* Status row - full width below the grid */}
      <div className="flex items-center gap-2">
        <p className="text-muted-foreground text-sm">
          {pkg.carrier === 'amazon' ? 'Shipping Status:' : 'Status:'}
        </p>
        <StatusSelector 
          currentStatus={pkg.status} 
          onStatusChange={(value) => {
            // If changing to processed, show location dialog
            if (value === 'processed') {
              setSelectedLocation('locker');
              setCustomLocation('');
              setShowLocationDialog(true);
            } else {
              updateStatusMutation.mutate({ status: value });
            }
          }}
          disabled={updateStatusMutation.isPending}
        />
      </div>

      <div className="text-sm">
        <div className="flex items-center gap-2 mb-2">
          <FileText className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-medium">Notes</h3>
          {!isEditingNotes && (
            <button
              onClick={() => {
                setEditedNotes(savedNotes !== null ? savedNotes : (pkg.description || ''));
                setIsEditingNotes(true);
              }}
              className="inline-flex items-center"
              aria-label="Edit notes"
              data-testid="button-edit-notes"
            >
              <EditIcon className="text-muted-foreground" />
            </button>
          )}
        </div>
        {isEditingNotes ? (
          <div className="space-y-2">
            <Textarea
              value={editedNotes}
              onChange={(e) => setEditedNotes(e.target.value)}
              placeholder="Add notes about this package..."
              className="min-h-[80px] text-sm"
              autoFocus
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
        ) : (
          <p 
            className="text-muted-foreground cursor-pointer hover:text-foreground transition-colors"
            onClick={() => {
              setEditedNotes(savedNotes !== null ? savedNotes : (pkg.description || ''));
              setIsEditingNotes(true);
            }}
            data-testid="text-notes"
          >
            {(savedNotes !== null ? savedNotes : pkg.description) || "Tap to add notes..."}
          </p>
        )}
      </div>

      <div className="border-t border-border pt-4 sm:pt-3">
        <div className="flex items-center gap-2 mb-2">
          <Tags className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-medium text-sm">Labels</h3>
        </div>
        <PackageLabelSelector
          packageId={pkg.id}
          packageLabels={packageLabels}
          packageCarrier={pkg.carrier}
          packageName={savedName !== null ? savedName : (pkg.name || undefined)}
          nameManuallyEdited={hasManuallyRenamed}
          onLabelsChange={() => refetchLabels()}
          onPackageNameChange={(newName) => setSavedName(newName)}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-4">
      <div className="border-t border-border pt-4 sm:pt-3 min-w-0">
        <div className="flex items-center gap-2 mb-2">
          <FileText className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-medium text-sm">P.O. Number</h3>
        </div>
        {isEditingPO ? (
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Input
                value={editedPO}
                onChange={(e) => setEditedPO(e.target.value)}
                placeholder="Enter P.O. number"
                className="h-8 text-sm pr-8 w-full"
                data-testid="input-po-number"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    handleSavePO();
                  } else if (e.key === 'Escape') {
                    handleCancelPOEdit();
                  }
                }}
                onBlur={() => {
                  setTimeout(() => {
                    handleCancelPOEdit();
                  }, 150);
                }}
                autoFocus
              />
              {editedPO && (
                <button 
                  type="button"
                  className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setEditedPO("");
                  }}
                  data-testid="button-clear-po"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <Button
              size="sm"
              onClick={handleSavePO}
              disabled={updatePOMutation.isPending}
              data-testid="button-save-po"
            >
              <Check className="h-4 w-4" />
            </Button>
          </div>
        ) : (
          <button
            onClick={() => setIsEditingPO(true)}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
            data-testid="button-edit-po"
          >
            <span>{savedPO ?? pkg.poNumber ?? "Not set"}</span>
            <EditIcon />
          </button>
        )}
      </div>

      <div className="border-t border-border pt-4 sm:pt-3 min-w-0">
        <div className="flex items-center gap-2 mb-2">
          <MapPin className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-medium text-sm">Delivery Location</h3>
        </div>
        {isEditingDeliveryLocation ? (
          <div className="flex items-center gap-2">
            <Input
              value={deliveryCustomLocation}
              onChange={(e) => setDeliveryCustomLocation(e.target.value)}
              placeholder="Enter custom location"
              className="min-w-0 flex-1 md:h-8"
              data-testid="input-delivery-location-custom"
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveDeliveryCustomLocation();
                if (e.key === 'Escape') setIsEditingDeliveryLocation(false);
              }}
              onBlur={() => {
                setTimeout(() => handleSaveDeliveryCustomLocation(), 150);
              }}
              autoFocus
            />
            <Button
              size="sm"
              onClick={handleSaveDeliveryCustomLocation}
              disabled={updateDeliveryLocationMutation.isPending}
              data-testid="button-save-delivery-location"
            >
              <Check className="h-4 w-4" />
            </Button>
          </div>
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
            <SelectTrigger className="md:h-8" data-testid="select-delivery-location-detail">
              <SelectValue placeholder="Select delivery location...">
                {pkg.deliveryLocation || undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {DELIVERY_LOCATION_PRESETS.map((loc) => (
                <SelectItem key={loc} value={loc}>{loc}</SelectItem>
              ))}
              <SelectItem value="__other__">Other…</SelectItem>
              {pkg.deliveryLocation && (
                <SelectItem value="__none__">Clear</SelectItem>
              )}
            </SelectContent>
          </Select>
        )}
      </div>
      </div>

      <div className="border-t border-border pt-4 sm:pt-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h3 className="font-medium text-sm">Photos</h3>
          <CameraCapture 
            packageId={pkg.id} 
            packageStatus={pkg.status}
            onProcess={() => {
              setSelectedLocation('locker');
              setCustomLocation('');
              setShowLocationDialog(true);
            }}
          />
        </div>
        {pkg.photos && pkg.photos.length > 0 ? (
          <PhotoGallery packageId={pkg.id} photos={pkg.photos} />
        ) : (
          <p className="text-sm text-muted-foreground">No photos yet. Tap the camera icon to add one.</p>
        )}
      </div>

      <div className="border-t border-border pt-4 sm:pt-3">
        <h3 className="font-heading font-semibold mb-4">Tracking History</h3>
        {eventsLoading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex gap-4 animate-pulse">
                <div className="h-3 w-3 rounded-full bg-muted" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-muted rounded w-3/4" />
                  <div className="h-3 bg-muted rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : newestEvents.length > 0 ? (
          <>
            <div className="space-y-0">
              {visibleEvents.map((event, index) => (
                <TimelineEvent key={event.id} event={event} isLast={index === visibleEvents.length - 1} />
              ))}
            </div>
            {newestEvents.length > 2 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-2"
                onClick={() => setShowAllEvents((current) => !current)}
                aria-expanded={showAllEvents}
                data-testid="button-toggle-tracking-history"
              >
                {showAllEvents ? "Show less" : "Show more"}
              </Button>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No tracking events available yet.</p>
        )}
      </div>

      {/* Cancel order button - visible on both mobile and desktop, hidden if already canceled or processed */}
      {pkg.status !== 'canceled' && pkg.status !== 'processed' && (
        <div className="border-t border-border pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              if (confirm('Cancel this package? It will be hidden from the main view and excluded from email syncs. You can find it later in the Canceled tab.')) {
                updateStatusMutation.mutate({ status: 'canceled' });
                onClose();
              }
            }}
            disabled={updateStatusMutation.isPending}
            data-testid="button-cancel-package"
            className="w-full gap-1.5 text-muted-foreground hover:text-destructive"
          >
            <Ban className="h-4 w-4" />
            Cancel Order
          </Button>
        </div>
      )}
      {pkg.status === 'canceled' && (
        <div className="border-t border-border pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              updateStatusMutation.mutate({ status: 'pending' });
            }}
            disabled={updateStatusMutation.isPending}
            data-testid="button-uncancel-package"
            className="w-full gap-1.5"
          >
            <RotateCcw className="h-4 w-4" />
            Restore Package
          </Button>
        </div>
      )}

      {/* ProTech OS (Ben, Dec 13): a package going back to a vendor belongs on the Returns tab, not in receiving. */}
      <div className="border-t border-border pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            returnMutation.mutate(!pkg.isReturn);
          }}
          disabled={returnMutation.isPending}
          data-testid="button-toggle-return"
          className="w-full gap-1.5"
        >
          <Undo2 className="h-4 w-4" />
          {pkg.isReturn ? 'Not a return: back to Packages' : 'This is a return'}
        </Button>
      </div>

      {/* Location Selection Dialog */}
      <AlertDialog open={showLocationDialog} onOpenChange={setShowLocationDialog}>
        <AlertDialogContent className="z-[200]" overlayClassName="z-[200]">
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where will this package be stored? This is required to complete processing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4 space-y-3">
            <Select value={selectedLocation} onValueChange={(val) => {
              setSelectedLocation(val);
              if (val !== '__custom') setCustomLocation('');
            }}>
              <SelectTrigger data-testid="select-location-mobile">
                <SelectValue placeholder="Select a location..." />
              </SelectTrigger>
              <SelectContent className="z-[300]">
                <SelectItem value="locker" data-testid="option-locker-mobile">Locker</SelectItem>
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
              data-testid="button-confirm-process-mobile"
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Mobile bottom padding for floating bar */}
      <div className="pb-20 sm:pb-0" />
    </div>
  );
}

// Location labels for display
const LOCATION_LABELS: Record<string, string> = {
  locker: 'Locker',
  on_site: 'On-Site',
  van: 'Van',
};

function getLocationLabel(value: string): string {
  return LOCATION_LABELS[value] || value;
}

// Desktop modal component with location dialog
function DesktopPackageModal({ 
  pkg, 
  open, 
  onOpenChange, 
  onMutationStateChange 
}: { 
  pkg: PackageWithLabels; 
  open: boolean; 
  onOpenChange: (open: boolean) => void; 
  onMutationStateChange?: (isMutating: boolean) => void;
}) {
  const { toast } = useToast();
  const [showLocationDialog, setShowLocationDialog] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState('locker');
  const [customLocation, setCustomLocation] = useState('');

  if (!open) return null;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onOpenChange(false);
    }
  };

  const handleProcessClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedLocation('locker');
    setCustomLocation('');
    setShowLocationDialog(true);
  };

  const handleConfirmProcess = () => {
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
    onMutationStateChange?.(true);
    apiRequest('PATCH', `/api/packages/${pkg.id}/status`, { 
      status: 'processed',
      processedLocation: finalLocation 
    })
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
        queryClient.invalidateQueries({ queryKey: ['/api/packages', pkg.id] });
        onOpenChange(false);
      })
      .finally(() => onMutationStateChange?.(false));
  };

  const handleUnarchiveClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    onMutationStateChange?.(true);
    apiRequest('PATCH', `/api/packages/${pkg.id}/status`, { status: 'delivered' })
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
        queryClient.invalidateQueries({ queryKey: ['/api/packages', pkg.id] });
        onOpenChange(false);
      })
      .finally(() => onMutationStateChange?.(false));
  };

  const handleDeleteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (confirm('Delete this package? This cannot be undone.')) {
      onMutationStateChange?.(true);
      apiRequest('DELETE', `/api/packages/${pkg.id}`)
        .then(() => {
          queryClient.invalidateQueries({ queryKey: ['/api/packages'] });
          onOpenChange(false);
        })
        .finally(() => onMutationStateChange?.(false));
    }
  };

  const modalContent = (
    <>
      <div 
        data-covers-bar=""
        data-state="open"
        style={motionStyle("centered")}
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 pt-motion-pair"
        onClick={handleBackdropClick}
      >
        <div 
          data-state="open"
          className="bg-background w-full max-w-2xl max-h-[85dvh] rounded-lg shadow-lg relative mx-4 pt-motion-pair pt-motion-center"
          onClick={(e) => e.stopPropagation()}
        >
          <button 
            onClick={(e) => { e.stopPropagation(); onOpenChange(false); }}
            className="absolute right-4 top-4 rounded-sm opacity-70 hover:opacity-100 focus:outline-none z-10"
          >
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </button>

          <div className="overflow-y-auto max-h-[85dvh] p-6">
            <div className="hidden sm:flex gap-3 justify-end pr-8 mb-4">
              {pkg.status === 'processed' ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleUnarchiveClick}
                  data-testid="button-desktop-unarchive"
                  className="gap-1.5"
                >
                  <RotateCcw className="h-4 w-4" />
                  Mark Active
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleProcessClick}
                  data-testid="button-desktop-process"
                  className="gap-1.5"
                >
                  <CheckCheck className="h-4 w-4" />
                  Process
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                size="icon"
                onClick={handleDeleteClick}
                data-testid="button-desktop-delete"
                title="Delete package"
                aria-label="Delete package"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            <PackageDetailContent pkg={pkg} onClose={() => onOpenChange(false)} onMutationStateChange={onMutationStateChange} hideDesktopButtons={true} />
          </div>
        </div>
      </div>

      {/* Location Selection Dialog */}
      <AlertDialog open={showLocationDialog} onOpenChange={setShowLocationDialog}>
        <AlertDialogContent className="z-[200]" overlayClassName="z-[200]" onClick={(e) => e.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where will this package be stored? This is required to complete processing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4 space-y-3">
            <Select value={selectedLocation} onValueChange={(val) => {
              setSelectedLocation(val);
              if (val !== '__custom') setCustomLocation('');
            }}>
              <SelectTrigger data-testid="select-location">
                <SelectValue placeholder="Select a location..." />
              </SelectTrigger>
              <SelectContent className="z-[300]">
                <SelectItem value="locker" data-testid="option-locker">Locker</SelectItem>
                <SelectItem value="on_site" data-testid="option-on-site">On-Site</SelectItem>
                <SelectItem value="van" data-testid="option-van">Van</SelectItem>
                <SelectItem value="Ben's House" data-testid="option-bens-house">Ben's House</SelectItem>
                <SelectItem value="__custom" data-testid="option-custom">Custom...</SelectItem>
              </SelectContent>
            </Select>
            {selectedLocation === '__custom' && (
              <Input
                placeholder="Enter location..."
                value={customLocation}
                onChange={(e) => setCustomLocation(e.target.value)}
                data-testid="input-custom-location"
                autoFocus
              />
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-location">Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleConfirmProcess}
              disabled={!selectedLocation || (selectedLocation === '__custom' && !customLocation.trim())}
              data-testid="button-confirm-process"
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return createPortal(<div className="protrack-portal contents">{modalContent}</div>, document.body);
}

export function PackageDetail({ pkg, open, onOpenChange, onMutationStateChange, mobileActions }: PackageDetailProps) {
  const isMobile = useIsMobile();
  const lastPkgRef = useRef<PackageWithLabels | null>(null);
  
  if (pkg) {
    lastPkgRef.current = pkg;
  }
  
  const displayPkg = pkg || lastPkgRef.current;

  if (!displayPkg) return null;

  if (isMobile) {
    return (
      <>
        <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
          <SheetContent side="bottom" className="h-[90dvh] flex flex-col" showOverlay={false}>
            {/* Keep the non-modal backdrop in the sheet's presence lifecycle
                but outside its transform, so it covers the entire viewport. */}
            {createPortal(
              <div
                aria-hidden
                data-covers-bar=""
                data-state={open ? "open" : "closed"}
                style={motionStyle("panel")}
                className="fixed inset-0 z-[49] backdrop-blur-sm bg-black/20 pt-motion-pair"
                onClick={() => onOpenChange(false)}
              />,
              document.body,
            )}
            <SheetHeader className="sr-only">
              <SheetTitle>Package Details</SheetTitle>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto pt-2">
              <PackageDetailContent pkg={displayPkg} onClose={() => onOpenChange(false)} onMutationStateChange={onMutationStateChange} />
            </div>
            {mobileActions}
          </SheetContent>
        </Sheet>
      </>
    );
  }

  return (
    <DesktopPackageModal 
      pkg={displayPkg} 
      open={open} 
      onOpenChange={onOpenChange} 
      onMutationStateChange={onMutationStateChange} 
    />
  );
}
