import { useState, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { usePhotoDialog } from "@/pages/protrack-app/contexts/photo-dialog-context";
import { Button } from "@/pages/protrack-app/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/pages/protrack-app/components/ui/avatar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/pages/protrack-app/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/pages/protrack-app/components/ui/dropdown-menu";
import { ThemeToggle } from "@/pages/protrack-app/components/theme-toggle";
import { PackageCard } from "@/pages/protrack-app/components/package-card";
import { PackageListRow } from "@/pages/protrack-app/components/package-list-row";
import { StatsCards } from "@/pages/protrack-app/components/stats-cards";
import { EmptyState } from "@/pages/protrack-app/components/empty-state";
import { AddPackageForm } from "@/pages/protrack-app/components/add-package-form";
import { PackageDetail } from "@/pages/protrack-app/components/package-detail";
import { PackageFilters } from "@/pages/protrack-app/components/package-filters";
import { SkeletonCard, SkeletonStats } from "@/pages/protrack-app/components/skeleton-card";
import { Badge } from "@/pages/protrack-app/components/ui/badge";
import { useToast } from "@/pages/protrack-app/hooks/use-toast";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { 
  Package, 
  Plus, 
  LogOut, 
  Settings,
  RefreshCw,
  Clock,
  Trash2,
  CheckSquare,
  Square,
  Download,
  X,
  ArrowLeft,
  Camera,
  CheckCheck,
  RotateCcw,
  ClipboardList,
  Search,
  Filter,
  Check,
  Images,
  LayoutGrid,
  List,
  Tags
} from "lucide-react";
import { Input } from "@/pages/protrack-app/components/ui/input";
import { Link, useLocation } from "wouter";
import type { Package as PackageType, PackageWithLabels, Carrier, PackageStatus, Label, ProcessedLocation } from "@shared/schema/protrack";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/pages/protrack-app/components/ui/select";
import { isToday } from "date-fns";
import { formatDateEST } from "@/pages/protrack-app/lib/date-utils";

const PROCESSED_PAGE_SIZE = 20;

interface ProcessedPackagesPage {
  packages: PackageWithLabels[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface PackageCounts {
  deployed: number;
  processed: number;
  canceled: number;
}

interface EmailSyncSettings {
  lastEmailScan: string | null;
}

export default function Home() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { isPhotoDialogOpen } = usePhotoDialog();
  const [, navigate] = useLocation();
  const [showAddPackage, setShowAddPackage] = useState(false);
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<PackageStatus | "all">("all");
  const [carrierFilter, setCarrierFilter] = useState<Carrier | "all">("all");
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [selectedPackages, setSelectedPackages] = useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showSingleDeleteConfirm, setShowSingleDeleteConfirm] = useState(false);
  const [packageToDelete, setPackageToDelete] = useState<string | null>(null);
  const [processedPage, setProcessedPage] = useState(1);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [isExporting, setIsExporting] = useState(false);

  const [detailOpen, setDetailOpen] = useState(false);
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false); // Track if a mutation is in progress
  const [showProcessLocationDialog, setShowProcessLocationDialog] = useState(false);
  const [processSelectedLocation, setProcessSelectedLocation] = useState('');
  const [processCustomLocation, setProcessCustomLocation] = useState('');
  const [packageToProcess, setPackageToProcess] = useState<string | null>(null);
  
  // View mode state with localStorage persistence (grid = cards, list = table rows)
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('protrack-view-mode');
      return saved === 'list' ? 'list' : 'grid';
    }
    return 'grid';
  });
  
  // Detect if mobile screen (< 640px, matches sm: breakpoint)
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.innerWidth < 640;
    }
    return false;
  });
  
  // Listen for window resize to update mobile detection
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 640);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  
  // Persist view mode to localStorage (only store non-mobile preference)
  useEffect(() => {
    if (!isMobile) {
      localStorage.setItem('protrack-view-mode', viewMode);
    }
  }, [viewMode, isMobile]);
  
  // Effective view mode: always grid on mobile, use state on desktop
  const effectiveViewMode = isMobile ? 'grid' : viewMode;

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    setProcessedPage(1);
    setSelectedPackages(new Set());
    setSelectionMode(false);
  }, [search, statusFilter, carrierFilter, labelFilter]);

  const { data: packages = [], isLoading: isActiveLoading } = useQuery<PackageWithLabels[]>({
    queryKey: ["/api/packages", "active"],
    refetchInterval: 30000, // Refresh every 30 seconds
    refetchOnWindowFocus: true, // Refresh when user returns to tab
  });

  const { data: packageCounts } = useQuery<PackageCounts>({
    queryKey: ["/api/packages", "counts"],
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });

  const {
    data: emailSettings,
    isLoading: isEmailSettingsLoading,
    isError: isEmailSettingsError,
  } = useQuery<EmailSyncSettings>({
    queryKey: ["/api/email/settings"],
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });

  // This is the last completed email scan, not a sync attempt or carrier refresh.
  const lastEmailScan = emailSettings?.lastEmailScan;
  const lastEmailScanDate = typeof lastEmailScan === "string"
    ? new Date(lastEmailScan)
    : null;
  const lastSyncLabel = isEmailSettingsLoading
    ? "…"
    : isEmailSettingsError
      ? "Unavailable"
      : lastEmailScan === null
        ? "Never synced"
        : lastEmailScanDate && !Number.isNaN(lastEmailScanDate.getTime())
          ? formatDateEST(lastEmailScanDate, "M/d h:mma").toLowerCase()
          : "Unavailable";
  const lastSyncIndicator = (
    <span
      className="absolute right-0 top-full mt-0.5 inline-flex items-center gap-0.5 whitespace-nowrap text-[9px] leading-[10px] text-muted-foreground"
      title="Last completed email sync (Eastern Time)"
      aria-label={`Last completed email sync: ${lastSyncLabel}`}
    >
      <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
      <span>{lastSyncLabel}</span>
    </span>
  );

  const processedQueryString = useMemo(() => {
    const params = new URLSearchParams({
      page: String(processedPage),
      limit: String(PROCESSED_PAGE_SIZE),
    });
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (carrierFilter !== "all") params.set("carrier", carrierFilter);
    if (labelFilter) params.set("label", labelFilter);
    return params.toString();
  }, [processedPage, debouncedSearch, carrierFilter, labelFilter]);

  const {
    data: processedData,
    isLoading: isProcessedLoading,
    isFetching: isProcessedFetching,
  } = useQuery<ProcessedPackagesPage>({
    queryKey: ["/api/packages", "processed", processedQueryString],
    queryFn: async () => {
      const response = await apiRequest("GET", `/api/packages/processed?${processedQueryString}`);
      return response.json();
    },
    enabled: statusFilter === "processed",
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (processedData && processedPage > processedData.totalPages) {
      setProcessedPage(processedData.totalPages);
    }
  }, [processedData, processedPage]);

  const isLoading = statusFilter === "processed" ? isProcessedLoading : isActiveLoading;
  const processedPackages = processedData?.packages ?? [];

  // Derive selectedPackage from the currently loaded active and processed packages
  const selectedPackage = useMemo(() => {
    if (!selectedPackageId) return null;
    return packages.find(p => p.id === selectedPackageId)
      || processedPackages.find(p => p.id === selectedPackageId)
      || null;
  }, [selectedPackageId, packages, processedPackages]);

  // Handle opening detail - set both package ID and open state
  const handleOpenDetail = (pkgId: string) => {
    setSelectedPackageId(pkgId);
    setDetailOpen(true);
  };

  // Handle closing detail - close first (for animation), then clear ID after delay
  // Prevent closing while a mutation is in progress to avoid race conditions
  const handleCloseDetail = (open: boolean) => {
    if (!open) {
      // Don't close if a mutation is pending - prevents accidental closes during processing
      if (isProcessing) {
        return;
      }
      setDetailOpen(false);
      // Clear the package ID after animation completes (300ms matches sheet animation)
      setTimeout(() => setSelectedPackageId(null), 350);
    }
  };

  // Sync mutation - scans emails for new packages THEN refreshes existing ones (sequential to avoid duplicate notifications)
  const syncMutation = useMutation({
    mutationFn: async () => {
      // Run email scan first to get P.O. numbers and status updates from emails
      const scanRes = await apiRequest('POST', '/api/email/scan').then(r => r.json()).catch(() => ({ newPackages: 0 }));
      // Then refresh from carrier APIs (uses updated package data including P.O.)
      const refreshRes = await apiRequest('POST', '/api/packages/refresh-all').then(r => r.json()).catch(() => ({ refreshed: 0, total: 0 }));
      return { scan: scanRes, refresh: refreshRes };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    },
    onError: () => {
      toast({
        title: "Sync failed",
        description: "Failed to sync packages",
        variant: "destructive",
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/email/settings"] });
    },
  });

  // Bulk delete mutation
  const bulkDeleteMutation = useMutation({
    mutationFn: async (packageIds: string[]) => {
      const res = await apiRequest('POST', '/api/packages/bulk-delete', { packageIds });
      return res.json();
    },
    onMutate: () => {
      setIsProcessing(true);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      setSelectedPackages(new Set());
      setSelectionMode(false);
      setDetailOpen(false); // Close detail after successful delete
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete packages",
        variant: "destructive",
      });
    },
    onSettled: () => {
      setIsProcessing(false);
    },
  });

  // Bulk process mutation
  const bulkProcessMutation = useMutation({
    mutationFn: async ({ packageIds, processedLocation }: { packageIds: string[]; processedLocation: ProcessedLocation }) => {
      const res = await apiRequest('POST', '/api/packages/bulk-process', { packageIds, processedLocation });
      return res.json();
    },
    onMutate: () => {
      // Prevent accidental dialog closes while processing
      setIsProcessing(true);
    },
    onSuccess: (data: { processed: number; skippedForPhotos: number; skippedPackages: string[] }) => {
      // Show toast FIRST before any state/query changes to avoid race conditions
      if (data.skippedForPhotos > 0) {
        toast({
          title: "Photos required",
          description: `${data.skippedForPhotos} package(s) skipped - take at least 1 photo before marking as processed`,
          variant: "destructive",
        });
      } else if (data.processed > 0) {
        toast({
          title: "Packages processed",
          description: `${data.processed} package(s) marked as processed`,
        });
        // Only close detail and reset selection if something was actually processed
        setDetailOpen(false);
      }
      
      // Then invalidate queries and reset state
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      setSelectedPackages(new Set());
      setSelectionMode(false);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to process packages",
        variant: "destructive",
      });
    },
    onSettled: () => {
      // Always clear processing state when done
      setIsProcessing(false);
    },
  });

  // Bulk unarchive mutation (mark back to active)
  const bulkUnarchiveMutation = useMutation({
    mutationFn: async (packageIds: string[]) => {
      const res = await apiRequest('POST', '/api/packages/bulk-unarchive', { packageIds });
      return res.json();
    },
    onMutate: () => {
      setIsProcessing(true);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      setSelectedPackages(new Set());
      setSelectionMode(false);
      setDetailOpen(false); // Close detail after successful unarchive
      toast({
        title: "Packages restored",
        description: "Selected packages have been restored to active",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to restore packages",
        variant: "destructive",
      });
    },
    onSettled: () => {
      setIsProcessing(false);
    },
  });

  const { data: labels = [] } = useQuery<Label[]>({
    queryKey: ["/api/labels"],
  });

  const packageLabelsMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const pkg of packages) {
      if (pkg.labels && pkg.labels.length > 0) {
        map[pkg.id] = pkg.labels.map(l => l.id);
      }
    }
    return map;
  }, [packages]);

  const filteredPackages = useMemo(() => {
    if (statusFilter === "processed") {
      return processedPackages;
    }

    const statusOrder: Record<string, number> = {
      picked_up: 6,
      delivered: 4,
      out_for_delivery: 3,
      in_transit: 2,
      pending: 1,
    };
    
    return packages
      .filter((pkg) => {
        // Canceled tab: only show canceled packages
        if (statusFilter === "canceled") {
          if (pkg.status !== "canceled") return false;
        } else {
          // Deployed tab: hide processed and canceled packages
          if (pkg.status === "processed" || pkg.status === "canceled") return false;
        }
        
        if (search) {
          const searchLower = search.toLowerCase();
          const matchesSearch =
            pkg.trackingNumber.toLowerCase().includes(searchLower) ||
            pkg.name?.toLowerCase().includes(searchLower) ||
            pkg.carrier.toLowerCase().includes(searchLower) ||
            pkg.poNumber?.toLowerCase().includes(searchLower);
          if (!matchesSearch) return false;
        }
        
        if (statusFilter !== "all" && statusFilter !== "canceled" && pkg.status !== statusFilter) return false;
        if (carrierFilter !== "all" && pkg.carrier !== carrierFilter) return false;
        
        if (labelFilter) {
          const pkgLabels = packageLabelsMap[pkg.id] || [];
          if (!pkgLabels.includes(labelFilter)) return false;
        }
        
        return true;
      })
      .sort((a, b) => {
        // Deployed packages: sort by status priority
        return (statusOrder[b.status] || 0) - (statusOrder[a.status] || 0);
      });
  }, [packages, processedPackages, search, statusFilter, carrierFilter, labelFilter, packageLabelsMap]);

  const deployedCount = packageCounts?.deployed
    ?? packages.filter(pkg => pkg.status !== "processed" && pkg.status !== "canceled").length;
  const processedCount = packageCounts?.processed ?? processedData?.total ?? 0;
  const canceledCount = packageCounts?.canceled
    ?? packages.filter(pkg => pkg.status === "canceled").length;
  const totalPackageCount = deployedCount + processedCount + canceledCount;
  const processedResultStart = processedData && processedData.total > 0
    ? (processedData.page - 1) * processedData.pageSize + 1
    : 0;
  const processedResultEnd = processedData
    ? Math.min(processedData.page * processedData.pageSize, processedData.total)
    : 0;

  const handleSelectAll = () => {
    if (filteredPackages.length === 0) return;
    if (filteredPackages.every(pkg => selectedPackages.has(pkg.id))) {
      setSelectedPackages(new Set());
      setSelectionMode(false);
    } else {
      setSelectedPackages(new Set(filteredPackages.map(p => p.id)));
    }
  };

  const handleSelectPackage = (pkgId: string) => {
    const next = new Set(selectedPackages);
    if (next.has(pkgId)) next.delete(pkgId);
    else next.add(pkgId);
    if (next.size === 0) setSelectionMode(false);
    setSelectedPackages(next);
  };

  const handleBulkDelete = () => {
    if (selectedPackages.size === 0) return;
    setShowDeleteConfirm(true);
  };

  const confirmBulkDelete = () => {
    bulkDeleteMutation.mutate(Array.from(selectedPackages));
    setShowDeleteConfirm(false);
  };

  const handleBulkProcess = () => {
    if (selectedPackages.size === 0) return;
    setPackageToProcess(null); // null means bulk mode
    setProcessSelectedLocation('');
    setProcessCustomLocation('');
    setShowProcessLocationDialog(true);
  };

  const handleSingleProcess = (pkgId: string) => {
    setPackageToProcess(pkgId);
    setProcessSelectedLocation('');
    setProcessCustomLocation('');
    setShowProcessLocationDialog(true);
  };

  const handleSingleDelete = (pkgId: string) => {
    setPackageToDelete(pkgId);
    setShowSingleDeleteConfirm(true);
  };
  
  const handleConfirmBulkProcess = () => {
    const finalLocation = processSelectedLocation === '__custom' ? processCustomLocation.trim() : processSelectedLocation;
    if (!finalLocation) {
      toast({
        title: "Location required",
        description: "Please select or enter a storage location",
        variant: "destructive",
      });
      return;
    }
    const packageIds = packageToProcess ? [packageToProcess] : Array.from(selectedPackages);
    bulkProcessMutation.mutate({ packageIds, processedLocation: finalLocation });
    setShowProcessLocationDialog(false);
    setProcessSelectedLocation('');
    setProcessCustomLocation('');
    setPackageToProcess(null);
  };

  const handleBulkUnarchive = () => {
    if (selectedPackages.size === 0) return;
    bulkUnarchiveMutation.mutate(Array.from(selectedPackages));
  };

  const handleExportCSV = async () => {
    if (filteredPackages.length === 0) return;
    setIsExporting(true);

    try {
      let packagesToExport = filteredPackages;

      if (statusFilter === "processed") {
        const firstPageParams = new URLSearchParams(processedQueryString);
        firstPageParams.set("page", "1");
        const firstResponse = await apiRequest("GET", `/api/packages/processed?${firstPageParams.toString()}`);
        const firstPage: ProcessedPackagesPage = await firstResponse.json();
        packagesToExport = [...firstPage.packages];

        for (let page = 2; page <= firstPage.totalPages; page += 1) {
          const pageParams = new URLSearchParams(firstPageParams);
          pageParams.set("page", String(page));
          const response = await apiRequest("GET", `/api/packages/processed?${pageParams.toString()}`);
          const result: ProcessedPackagesPage = await response.json();
          packagesToExport.push(...result.packages);
        }
      }

      const headers = ['Tracking Number', 'Carrier', 'Name', 'Status', 'Estimated Delivery'];
      const rows = packagesToExport.map(pkg => [
        pkg.trackingNumber,
        pkg.carrier,
        pkg.name || '',
        pkg.status,
        pkg.estimatedDelivery ? formatDateEST(pkg.estimatedDelivery, 'MM/dd/yyyy') : ''
      ]);

      // A-TRK-18: quotes inside a cell are doubled, and a cell that starts like a formula is neutralized.
      const csvCell = (cell: string) => `"${(/^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell).replace(/"/g, '""')}"`;
      const csvContent = [
        headers.join(','),
        ...rows.map(row => row.map(csvCell).join(','))
      ].join('\n');

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `packages-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      toast({
        title: "Export failed",
        description: error instanceof Error ? error.message : "Unable to export packages",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const stats = useMemo(() => {
    // Dashboard stats only represent packages currently in the deployed workflow.
    const activePackages = packages.filter(
      (p) => p.status !== "processed" && p.status !== "canceled",
    );
    return {
      total: activePackages.length,
      pending: activePackages.filter((p) => p.status === "pending").length,
      shipped: activePackages.filter((p) => p.status === "in_transit").length,
      outForDelivery: activePackages.filter((p) => p.status === "out_for_delivery").length,
      deliveredToday: activePackages.filter(
        (p) => p.status === "delivered"
      ).length,
    };
  }, [packages]);

  const allDelivered = useMemo(() => {
    const activePackages = packages.filter((p) => !p.isArchived);
    return activePackages.length > 0 && activePackages.every((p) => p.status === "delivered");
  }, [packages]);

  const userInitials = user?.firstName && user?.lastName
    ? `${user.firstName[0]}${user.lastName[0]}`
    : user?.email?.[0]?.toUpperCase() || "U";

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-14 z-10 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="h-9 w-9 rounded-md flex items-center justify-center" style={{ backgroundColor: '#63C9FF' }}>
              <Package className="h-5 w-5 text-white" />
            </div>
            <span className="font-heading font-bold text-xl hidden sm:inline">ProTrack</span>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            
            <Button 
              onClick={() => setShowAddPackage(true)}
              className="gap-2"
              data-testid="button-add-package"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">Add Package</span>
            </Button>

            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="relative h-9 w-9 rounded-full" data-testid="button-protrack-user-menu">
                  <Avatar className="h-9 w-9">
                    <AvatarImage 
                      src={undefined} 
                      alt={user?.firstName || "User"} 
                      className="object-cover"
                    />
                    <AvatarFallback>{userInitials}</AvatarFallback>
                  </Avatar>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <div className="flex items-center gap-2 p-2">
                  <Avatar className="h-8 w-8">
                    <AvatarImage 
                      src={undefined} 
                      alt={user?.firstName || "User"}
                      className="object-cover"
                    />
                    <AvatarFallback>{userInitials}</AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {user?.firstName} {user?.lastName}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {user?.email}
                    </p>
                  </div>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/settings" className="cursor-pointer" data-testid="link-settings">
                    <Settings className="h-4 w-4 mr-2" />
                    Settings
                  </Link>
                </DropdownMenuItem>
                {user?.role === 'admin' && (
                  <DropdownMenuItem asChild>
                    <Link href="/audit-logs" className="cursor-pointer" data-testid="link-audit-logs">
                      <ClipboardList className="h-4 w-4 mr-2" />
                      Activity Log
                    </Link>
                  </DropdownMenuItem>
                )}
                {/* ProTech OS: signs out of ProTech OS (D-07). */}
                <DropdownMenuItem
                  className="cursor-pointer"
                  data-testid="button-logout"
                  onSelect={async () => {
                    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } }).catch(() => {});
                    window.location.href = '/login';
                  }}
                >
                  <LogOut className="h-4 w-4 mr-2" />
                  Sign Out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

        <main className="container mx-auto px-4 py-6 space-y-6 pb-20">
          <div>
            <h1 className="font-heading text-2xl sm:text-3xl font-bold mb-1" data-testid="text-welcome">
              Welcome back{user?.firstName ? `, ${user.firstName}` : ""}
            </h1>
            <p className="text-muted-foreground">
              Track all your packages in one place
            </p>
          </div>

        {isLoading ? (
          <SkeletonStats />
        ) : (
          <StatsCards 
            totalPackages={stats.total}
            pending={stats.pending}
            shipped={stats.shipped}
            outForDelivery={stats.outForDelivery}
            deliveredToday={stats.deliveredToday}
            activeFilter={statusFilter}
            onFilterChange={setStatusFilter}
          />
        )}

        <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="relative w-48">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-9"
                    data-testid="input-search"
                  />
                </div>
                
                <div className="flex items-center gap-1">
                  {selectionMode && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleSelectAll}
                      disabled={filteredPackages.length === 0}
                      className="sm:hidden"
                      data-testid="button-select-all"
                    >
                      {filteredPackages.length > 0 && filteredPackages.every(pkg => selectedPackages.has(pkg.id)) ? 'Deselect All' : 'Select All'}
                    </Button>
                  )}
                  
                  {/* View toggle - hidden on mobile */}
                  <div className="hidden sm:flex items-center border rounded-md">
                    <Button
                      variant={viewMode === 'grid' ? 'default' : 'ghost'}
                      size="icon"
                      className="rounded-r-none h-9 w-9"
                      onClick={() => setViewMode('grid')}
                      data-testid="button-view-grid"
                      title="Grid view"
                    >
                      <LayoutGrid className="h-4 w-4" />
                    </Button>
                    <Button
                      variant={viewMode === 'list' ? 'default' : 'ghost'}
                      size="icon"
                      className="rounded-l-none h-9 w-9"
                      onClick={() => setViewMode('list')}
                      data-testid="button-view-list"
                      title="List view"
                    >
                      <List className="h-4 w-4" />
                    </Button>
                  </div>
                  
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={handleExportCSV}
                    disabled={filteredPackages.length === 0 || isExporting}
                    data-testid="button-export-csv"
                    title="Export CSV"
                    className="hidden sm:inline-flex"
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                  <div className="relative hidden sm:flex">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => syncMutation.mutate()}
                      disabled={syncMutation.isPending}
                      data-testid="button-sync"
                      className="hidden sm:inline-flex"
                    >
                      <RefreshCw className={`h-4 w-4 mr-1 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
                      Sync
                    </Button>
                    {lastSyncIndicator}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between">
                <h2 className="font-heading text-lg font-semibold flex items-center gap-2">
                  {statusFilter === "processed" ? "Processed" : statusFilter === "canceled" ? "Canceled" : "Deployed"}
                  <Badge variant="secondary" className="text-xs font-normal" data-testid="badge-section-count">
                    {statusFilter === "processed" ? processedCount : statusFilter === "canceled" ? canceledCount : deployedCount}
                  </Badge>
                </h2>
                <div className="flex items-center gap-1 sm:hidden">
                  <div className="relative flex">
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => syncMutation.mutate()}
                      disabled={syncMutation.isPending}
                      data-testid="button-sync-mobile"
                      aria-label="Sync"
                    >
                      <RefreshCw className={`h-4 w-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
                    </Button>
                    {lastSyncIndicator}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button 
                        variant={carrierFilter !== "all" ? "default" : "outline"} 
                        size="icon"
                        data-testid="button-carrier-filter"
                      >
                        <Filter className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {[
                      { value: "all", label: "All Carriers" },
                      { value: "fedex", label: "FedEx" },
                      { value: "ups", label: "UPS" },
                      { value: "usps", label: "USPS" },
                      { value: "amazon", label: "Amazon" },
                      { value: "other", label: "Other" },
                    ].map((option) => (
                      <DropdownMenuItem 
                        key={option.value} 
                        onClick={() => setCarrierFilter(option.value as Carrier | "all")}
                        className="flex items-center justify-between gap-2"
                      >
                        {option.label}
                        {carrierFilter === option.value && <Check className="h-4 w-4" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                  </DropdownMenu>
                  {labels.length > 0 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant={labelFilter ? "default" : "outline"}
                          size="icon"
                          data-testid="button-label-filter"
                          title="Filter by label"
                        >
                          <Tags className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => setLabelFilter(null)}
                          className="flex items-center justify-between gap-2"
                        >
                          All labels
                          {!labelFilter && <Check className="h-4 w-4" />}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {labels.map((label) => (
                          <DropdownMenuItem
                            key={label.id}
                            onClick={() => setLabelFilter(label.id)}
                            className="flex items-center justify-between gap-2"
                            data-testid={`button-filter-label-${label.id}`}
                          >
                            <span className="flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: label.color }}
                              />
                              {label.name}
                            </span>
                            {labelFilter === label.id && <Check className="h-4 w-4" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button 
                      variant={carrierFilter !== "all" ? "default" : "outline"} 
                      size="sm"
                      data-testid="button-carrier-filter-desktop"
                      className="hidden sm:inline-flex"
                    >
                      <Filter className="h-4 w-4 mr-1" />
                      {carrierFilter !== "all" ? carrierFilter.toUpperCase() : "Filter"}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {[
                      { value: "all", label: "All Carriers" },
                      { value: "fedex", label: "FedEx" },
                      { value: "ups", label: "UPS" },
                      { value: "usps", label: "USPS" },
                      { value: "amazon", label: "Amazon" },
                      { value: "other", label: "Other" },
                    ].map((option) => (
                      <DropdownMenuItem 
                        key={option.value} 
                        onClick={() => setCarrierFilter(option.value as Carrier | "all")}
                        className="flex items-center justify-between gap-2"
                      >
                        {option.label}
                        {carrierFilter === option.value && <Check className="h-4 w-4" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                {labels.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant={labelFilter ? "default" : "outline"}
                        size="sm"
                        data-testid="button-label-filter-desktop"
                        className="hidden sm:inline-flex"
                      >
                        <Tags className="h-4 w-4 mr-1" />
                        {labels.find((label) => label.id === labelFilter)?.name ?? "Label"}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => setLabelFilter(null)}
                        className="flex items-center justify-between gap-2"
                      >
                        All labels
                        {!labelFilter && <Check className="h-4 w-4" />}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {labels.map((label) => (
                        <DropdownMenuItem
                          key={label.id}
                          onClick={() => setLabelFilter(label.id)}
                          className="flex items-center justify-between gap-2"
                          data-testid={`button-filter-label-${label.id}`}
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: label.color }}
                            />
                            {label.name}
                          </span>
                          {labelFilter === label.id && <Check className="h-4 w-4" />}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-1 overflow-x-auto pb-1 border-b border-border">
              <Button
                variant={statusFilter === "all" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("all")}
                data-testid="tab-status-all"
              >
                All
              </Button>
              <Button
                variant={statusFilter === "pending" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("pending")}
                data-testid="tab-status-pending"
              >
                Pending
              </Button>
              <Button
                variant={statusFilter === "in_transit" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("in_transit")}
                data-testid="tab-status-in-transit"
              >
                In Transit
              </Button>
              <Button
                variant={statusFilter === "out_for_delivery" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("out_for_delivery")}
                data-testid="tab-status-out-for-delivery"
              >
                Out for Delivery
              </Button>
              <Button
                variant={statusFilter === "delivered" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("delivered")}
                data-testid="tab-status-delivered"
              >
                Delivered
              </Button>
              <Button
                variant={statusFilter === "exception" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("exception")}
                data-testid="tab-status-exception"
              >
                Exception
              </Button>
              <Button
                variant={statusFilter === "processed" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("processed")}
                data-testid="tab-status-processed"
              >
                Processed
              </Button>
              <Button
                variant={statusFilter === "canceled" ? "default" : "ghost"}
                size="sm"
                onClick={() => setStatusFilter("canceled")}
                data-testid="tab-status-canceled"
              >
                Canceled
              </Button>
            </div>

            {/* Desktop selection is always available without entering mobile long-press mode. */}
            <div className="hidden sm:flex items-center gap-3 rounded-lg border bg-card px-3 py-2" data-testid="desktop-bulk-toolbar">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={filteredPackages.length > 0 && filteredPackages.every(pkg => selectedPackages.has(pkg.id))}
                  onChange={handleSelectAll}
                  disabled={isLoading || filteredPackages.length === 0 || isProcessing}
                  className="h-4 w-4 accent-primary"
                  data-testid="checkbox-select-all-desktop"
                />
                Select all shown
              </label>
              {selectedPackages.size > 0 && (
                <>
                  <span className="text-sm text-muted-foreground">{selectedPackages.size} selected</span>
                  <div className="ml-auto flex items-center gap-2">
                    {statusFilter === "processed" ? (
                      <Button size="sm" variant="outline" onClick={handleBulkUnarchive} disabled={isProcessing}>
                        <RotateCcw className="h-4 w-4 mr-1" /> Deployed
                      </Button>
                    ) : statusFilter !== "canceled" ? (
                      <Button size="sm" variant="outline" onClick={handleBulkProcess} disabled={isProcessing} data-testid="button-desktop-process">
                        <CheckCheck className="h-4 w-4 mr-1" /> Process
                      </Button>
                    ) : null}
                    <Button size="sm" variant="destructive" onClick={handleBulkDelete} disabled={isProcessing} data-testid="button-desktop-delete">
                      <Trash2 className="h-4 w-4 mr-1" /> Delete
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setSelectedPackages(new Set()); setSelectionMode(false); }}>
                      Clear
                    </Button>
                  </div>
                </>
              )}
            </div>

            {isLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <SkeletonCard key={i} />
                ))}
              </div>
            ) : filteredPackages.length === 0 ? (
              totalPackageCount === 0 ? (
                <EmptyState 
                  type="no-packages" 
                  onAddPackage={() => setShowAddPackage(true)} 
                />
              ) : allDelivered && statusFilter !== "processed" ? (
                <EmptyState 
                  type="all-delivered" 
                  onAddPackage={() => setShowAddPackage(true)} 
                />
              ) : (
                <EmptyState type="no-results" />
              )
            ) : effectiveViewMode === 'list' ? (
              /* List View - Table-style rows */
              <motion.div 
                key={`${statusFilter}-list`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
                className="bg-card border rounded-lg overflow-hidden"
                onClick={(e) => {
                  const target = e.target as HTMLElement;
                  if (selectionMode && !target.closest('[data-package-card]')) {
                    setSelectionMode(false);
                    setSelectedPackages(new Set());
                  }
                }}
              >
                {filteredPackages.map((pkg) => (
                  <PackageListRow
                    key={pkg.id}
                    pkg={pkg}
                    onClick={() => handleOpenDetail(pkg.id)}
                    isSelected={selectedPackages.has(pkg.id)}
                    isEditMode={selectionMode}
                    onSelect={() => handleSelectPackage(pkg.id)}
                  />
                ))}
              </motion.div>
            ) : (
              /* Grid View - Card layout (default, always on mobile) */
              <motion.div 
                key={`${statusFilter}-grid`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
                className="grid grid-cols-1 md:grid-cols-2 gap-4"
                onClick={(e) => {
                  const target = e.target as HTMLElement;
                  if (selectionMode && !target.closest('[data-package-card]')) {
                    setSelectionMode(false);
                    setSelectedPackages(new Set());
                  }
                }}
              >
                {filteredPackages.map((pkg, index) => (
                  <motion.div
                    key={pkg.id}
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, delay: index * 0.03, ease: "easeOut" }}
                  >
                    <PackageCard
                      pkg={pkg}
                      onClick={() => selectionMode ? handleSelectPackage(pkg.id) : handleOpenDetail(pkg.id)}
                      onLongPress={() => {
                        if (!selectionMode) {
                          setSelectionMode(true);
                          setSelectedPackages(new Set([pkg.id]));
                        }
                      }}
                      isSelected={selectedPackages.has(pkg.id)}
                      isEditMode={selectionMode}
                      onSelect={() => handleSelectPackage(pkg.id)}
                      onProcess={() => handleSingleProcess(pkg.id)}
                      onDelete={() => handleSingleDelete(pkg.id)}
                      onUnarchive={() => bulkUnarchiveMutation.mutate([pkg.id])}
                      actionsDisabled={isProcessing}
                    />
                  </motion.div>
                ))}
              </motion.div>
            )}

          {statusFilter === "processed" && processedData && processedData.total > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
              <p className="text-sm text-muted-foreground" data-testid="text-processed-page-summary">
                Showing {processedResultStart}–{processedResultEnd} of {processedData.total}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={processedPage <= 1 || isProcessedFetching}
                  onClick={() => {
                    setProcessedPage(page => Math.max(1, page - 1));
                    setSelectedPackages(new Set());
                    setSelectionMode(false);
                  }}
                  data-testid="button-processed-previous"
                >
                  Previous
                </Button>
                <span className="min-w-[80px] text-center text-sm font-medium" data-testid="text-processed-page">
                  Page {processedData.page} of {processedData.totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={processedPage >= processedData.totalPages || isProcessedFetching}
                  onClick={() => {
                    setProcessedPage(page => Math.min(processedData.totalPages, page + 1));
                    setSelectedPackages(new Set());
                    setSelectionMode(false);
                  }}
                  data-testid="button-processed-next"
                >
                  Next
                </Button>
              </div>
            </div>
          )}

        </div>
        </main>

      <AddPackageForm 
        open={showAddPackage} 
        onOpenChange={setShowAddPackage} 
      />

      <PackageDetail
        pkg={selectedPackage}
        open={detailOpen}
        onOpenChange={handleCloseDetail}
        onMutationStateChange={setIsProcessing}
      />

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent className="max-w-[320px] rounded-xl shadow-2xl z-[300]" overlayClassName="z-[300]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete packages?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete {selectedPackages.size} package{selectedPackages.size !== 1 ? 's' : ''}. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-delete-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={confirmBulkDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-delete-confirm"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showSingleDeleteConfirm} onOpenChange={setShowSingleDeleteConfirm}>
        <AlertDialogContent className="max-w-[320px] rounded-xl shadow-2xl z-[300]" overlayClassName="z-[300]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete package?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this package. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-single-delete-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={() => {
                if (packageToDelete) {
                  bulkDeleteMutation.mutate([packageToDelete]);
                }
                setPackageToDelete(null);
                setShowSingleDeleteConfirm(false);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-single-delete-confirm"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Location selection dialog for processing */}
      <AlertDialog open={showProcessLocationDialog} onOpenChange={setShowProcessLocationDialog}>
        <AlertDialogContent className="max-w-[320px] rounded-xl shadow-2xl z-[300]" overlayClassName="z-[300]">
          <AlertDialogHeader>
            <AlertDialogTitle>Select Storage Location</AlertDialogTitle>
            <AlertDialogDescription>
              Where will this package be stored?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4 space-y-3">
            <Select value={processSelectedLocation} onValueChange={(val) => {
              setProcessSelectedLocation(val);
              if (val !== '__custom') setProcessCustomLocation('');
            }}>
              <SelectTrigger className="w-full" data-testid="select-process-location">
                <SelectValue placeholder="Select location..." />
              </SelectTrigger>
              <SelectContent className="z-[300]">
                <SelectItem value="locker" data-testid="option-locker">Locker</SelectItem>
                <SelectItem value="on_site" data-testid="option-on-site">On-Site</SelectItem>
                <SelectItem value="van" data-testid="option-van">Van</SelectItem>
                <SelectItem value="Ben's House" data-testid="option-bens-house">Ben's House</SelectItem>
                <SelectItem value="__custom" data-testid="option-custom">Custom...</SelectItem>
              </SelectContent>
            </Select>
            {processSelectedLocation === '__custom' && (
              <Input
                placeholder="Enter location..."
                value={processCustomLocation}
                onChange={(e) => setProcessCustomLocation(e.target.value)}
                data-testid="input-custom-process-location"
                autoFocus
              />
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel 
              onClick={() => {
                setShowProcessLocationDialog(false);
                setProcessSelectedLocation('');
                setProcessCustomLocation('');
                setPackageToProcess(null);
              }}
              data-testid="button-process-location-cancel"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction 
              onClick={handleConfirmBulkProcess}
              disabled={!processSelectedLocation || (processSelectedLocation === '__custom' && !processCustomLocation.trim())}
              data-testid="button-process-location-confirm"
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Sticky floating bottom navigation bar - rendered in portal to be above sheet */}
      {!isPhotoDialogOpen && !showAddPackage && !showDeleteConfirm && createPortal(
        <div className={`protrack-portal fixed bottom-[46px] z-[200] safe-area-pb pointer-events-auto sm:hidden ${
          (detailOpen && selectedPackage) || selectionMode
            ? 'right-4'
            : 'left-1/2 -translate-x-1/2'
        }`}>
          <div className={`glass-panel rounded-full flex items-center ${
            (detailOpen && selectedPackage) || selectionMode
              ? 'px-1.5 py-1.5 gap-2' 
              : 'px-3 py-2 gap-2 justify-between w-[min(calc(100vw-2rem),21rem)]'
          }`}>
            {detailOpen && selectedPackage ? (
            <>
              <Button
                variant="secondary"
                size="icon"
                onClick={() => handleCloseDetail(false)}
                data-testid="button-detail-cancel"
                className="rounded-full h-10 w-10"
              >
                <ArrowLeft className="h-5 w-5" />
              </Button>
              {selectedPackage.status === 'processed' ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    bulkUnarchiveMutation.mutate([selectedPackage.id]);
                  }}
                  disabled={bulkUnarchiveMutation.isPending}
                  data-testid="button-detail-mark-active"
                  className="rounded-full px-5 h-10 gap-2 text-sm"
                >
                  <RotateCcw className="h-5 w-5" />
                  Deployed
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={() => {
                    setPackageToProcess(selectedPackage.id);
                    setProcessSelectedLocation('');
                    setProcessCustomLocation('');
                    setShowProcessLocationDialog(true);
                  }}
                  disabled={bulkProcessMutation.isPending}
                  data-testid="button-detail-process"
                  className="rounded-full px-5 h-10 gap-2 text-sm bg-green-50 text-green-600 hover:bg-green-100 border-green-100 dark:bg-green-950/20 dark:text-green-400 dark:hover:bg-green-950/30 dark:border-green-900/30"
                >
                  <CheckCheck className="h-5 w-5" />
                  Process
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  if (selectedPackage && confirm('Delete this package? This cannot be undone.')) {
                    bulkDeleteMutation.mutate([selectedPackage.id]);
                    handleCloseDetail(false);
                  }
                }}
                disabled={bulkDeleteMutation.isPending}
                data-testid="button-detail-delete"
                className="rounded-full h-10 w-10 bg-red-50 text-destructive hover:text-destructive hover:bg-red-100 dark:bg-red-950/20 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-5 w-5" />
              </Button>
            </>
          ) : selectionMode ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  setSelectionMode(false);
                  setSelectedPackages(new Set());
                }}
                data-testid="button-bottom-cancel"
                className="rounded-full h-10 w-10"
              >
                <ArrowLeft className="h-5 w-5" />
              </Button>
              {statusFilter === "processed" ? (
                <Button
                  variant="secondary"
                  onClick={handleBulkUnarchive}
                  disabled={selectedPackages.size === 0 || bulkUnarchiveMutation.isPending}
                  data-testid="button-bottom-mark-active"
                  className="rounded-full px-5 h-10 gap-2 text-sm"
                >
                  <RotateCcw className="h-5 w-5" />
                  Deployed
                </Button>
              ) : (
                <Button
                  variant="outline"
                  onClick={handleBulkProcess}
                  disabled={selectedPackages.size === 0 || bulkProcessMutation.isPending}
                  data-testid="button-bottom-process"
                  className="rounded-full px-5 h-10 gap-2 text-sm bg-green-50 text-green-600 hover:bg-green-100 border-green-100 dark:bg-green-950/20 dark:text-green-400 dark:hover:bg-green-950/30 dark:border-green-900/30"
                >
                  <CheckCheck className="h-5 w-5" />
                  Process
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={handleBulkDelete}
                disabled={selectedPackages.size === 0 || bulkDeleteMutation.isPending}
                data-testid="button-bottom-delete"
                className="rounded-full h-10 w-10 bg-red-50 text-destructive hover:text-destructive hover:bg-red-100 dark:bg-red-950/20 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-5 w-5" />
              </Button>
            </>
          ) : (
            <>
              <div 
                className={`transition-all duration-300 ease-out ${
                  cameraMenuOpen 
                    ? 'opacity-0 pointer-events-none scale-95' 
                    : 'opacity-100 scale-100'
                }`}
              >
                <button
                  onPointerDown={() => setStatusFilter("all")}
                  data-testid="button-bottom-active"
                  className={`inline-flex items-center rounded-full px-4 h-10 gap-1.5 text-sm justify-center font-medium ${
                    statusFilter !== "processed" 
                      ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" 
                      : "text-muted-foreground"
                  }`}
                >
                  <Package className="h-4 w-4 flex-shrink-0" />
                  Deployed
                </button>
              </div>
              <div className="relative flex items-center">
                <div 
                  className={`absolute right-full flex items-center transition-all duration-300 ease-out ${
                    cameraMenuOpen 
                      ? 'opacity-100 translate-x-0 mr-2' 
                      : 'opacity-0 translate-x-4 pointer-events-none'
                  }`}
                >
                  <Button
                    variant="ghost"
                    onClick={() => {
                      navigate('/photos?mode=camera');
                      setCameraMenuOpen(false);
                    }}
                    className="rounded-full px-5 h-10 gap-2 text-sm whitespace-nowrap"
                    data-testid="button-slide-take-photos"
                  >
                    <Camera className="h-5 w-5" />
                    Take Photo
                  </Button>
                </div>
                <Button
                  variant="ghost"
                  onClick={() => setCameraMenuOpen(!cameraMenuOpen)}
                  className="rounded-full h-11 w-11 p-0"
                  style={{ backgroundColor: '#3b82f6', color: 'white' }}
                  data-testid="button-bottom-camera-menu"
                >
                  <Camera className="h-6 w-6" />
                </Button>
                <div 
                  className={`absolute left-full flex items-center transition-all duration-300 ease-out ${
                    cameraMenuOpen 
                      ? 'opacity-100 translate-x-0 ml-2' 
                      : 'opacity-0 -translate-x-4 pointer-events-none'
                  }`}
                >
                  <Button
                    variant="ghost"
                    onClick={() => {
                      navigate('/photos');
                      setCameraMenuOpen(false);
                    }}
                    className="rounded-full px-5 h-10 gap-2 text-sm whitespace-nowrap"
                    data-testid="button-slide-picked-up"
                  >
                    <Images className="h-5 w-5" />
                    Received
                  </Button>
                </div>
              </div>
              <div 
                className={`transition-all duration-300 ease-out ${
                  cameraMenuOpen 
                    ? 'opacity-0 pointer-events-none scale-95' 
                    : 'opacity-100 scale-100'
                }`}
              >
                <button
                  onPointerDown={() => setStatusFilter("processed")}
                  data-testid="button-bottom-processed"
                  className={`inline-flex items-center rounded-full px-4 h-10 gap-1.5 text-sm justify-center font-medium ${
                    statusFilter === "processed" 
                      ? "bg-green-500/10 text-green-600 dark:text-green-400" 
                      : "text-muted-foreground"
                  }`}
                >
                  <CheckCheck className="h-4 w-4 flex-shrink-0" />
                  Processed
                </button>
              </div>
            </>
          )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
