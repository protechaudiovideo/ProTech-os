import { PageTools } from "@/shell/PageTools";
import { EditIcon } from "@/components/ds/edit-icon";
import { packageLocationText } from "../lib/package-location";
import { useState, useMemo, useEffect, type ComponentType } from "react";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { format, formatDistanceToNow, isToday, isYesterday } from "date-fns";
import { PageHeader } from "@/components/page-chrome";
import {
  Search,
  Plus,
  Trash2,
  Archive,
  ArchiveRestore,
  CheckCircle,
  RefreshCw,
  Mail,
  ClipboardList,
  ShieldAlert,
  Type,
  Hash,
  MapPin,
  Activity,
  XCircle,
  RotateCcw,
  Camera,
  ImageOff,
  Tag,
  Settings,
  LogIn,
  Filter,
  X,
} from "lucide-react";
import { Link, useLocation } from "wouter";

interface AuditLog {
  id: string;
  userId: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: string;
  ipAddress?: string;
  createdAt: string;
  userName?: string;
  userEmail?: string;
}

const actionIcons: Record<string, ComponentType<{ className?: string }>> = {
  create: Plus,
  update: EditIcon,
  rename: Type,
  edit_tracking: Hash,
  edit_location: MapPin,
  edit_status: Activity,
  delete: Trash2,
  archive: Archive,
  unarchive: ArchiveRestore,
  process: CheckCircle,
  cancel: XCircle,
  restore: RotateCcw,
  add_photo: Camera,
  remove_photo: ImageOff,
  add_label: Tag,
  remove_label: Tag,
  bulk_archive: Archive,
  bulk_delete: Trash2,
  bulk_process: CheckCircle,
  bulk_unarchive: ArchiveRestore,
  email_scan: Mail,
  refresh: RefreshCw,
  gmail_connect: Mail,
  gmail_disconnect: Mail,
  settings_update: Settings,
  login: LogIn,
};

const actionColors: Record<string, string> = {
  create: "text-green-600 dark:text-green-400",
  update: "text-blue-600 dark:text-blue-400",
  rename: "text-blue-600 dark:text-blue-400",
  edit_tracking: "text-blue-600 dark:text-blue-400",
  edit_location: "text-sky-600 dark:text-sky-400",
  edit_status: "text-blue-600 dark:text-blue-400",
  delete: "text-red-600 dark:text-red-400",
  archive: "text-amber-600 dark:text-amber-400",
  unarchive: "text-teal-600 dark:text-teal-400",
  process: "text-purple-600 dark:text-purple-400",
  cancel: "text-red-600 dark:text-red-400",
  restore: "text-teal-600 dark:text-teal-400",
  add_photo: "text-indigo-600 dark:text-indigo-400",
  remove_photo: "text-red-600 dark:text-red-400",
  add_label: "text-cyan-600 dark:text-cyan-400",
  remove_label: "text-orange-600 dark:text-orange-400",
  bulk_archive: "text-amber-600 dark:text-amber-400",
  bulk_delete: "text-red-600 dark:text-red-400",
  bulk_process: "text-purple-600 dark:text-purple-400",
  bulk_unarchive: "text-teal-600 dark:text-teal-400",
  email_scan: "text-indigo-600 dark:text-indigo-400",
  refresh: "text-gray-600 dark:text-gray-400",
  gmail_connect: "text-green-600 dark:text-green-400",
  gmail_disconnect: "text-red-600 dark:text-red-400",
  settings_update: "text-gray-600 dark:text-gray-400",
  login: "text-gray-600 dark:text-gray-400",
};

const actionLabels: Record<string, string> = {
  create: "Created",
  update: "Updated",
  rename: "Renamed",
  edit_tracking: "Tracking Edited",
  edit_location: "Location Changed",
  edit_status: "Status Changed",
  delete: "Deleted",
  archive: "Picked Up",
  unarchive: "Unarchived",
  process: "Processed",
  cancel: "Canceled",
  restore: "Restored",
  add_photo: "Photo Added",
  remove_photo: "Photo Removed",
  add_label: "Label Added",
  remove_label: "Label Removed",
  bulk_archive: "Bulk Picked Up",
  bulk_delete: "Bulk Deleted",
  bulk_process: "Bulk Processed",
  bulk_unarchive: "Bulk Unarchived",
  email_scan: "Email Scan",
  refresh: "Refreshed",
  gmail_connect: "Gmail Connected",
  gmail_disconnect: "Gmail Disconnected",
  settings_update: "Settings Updated",
  login: "Logged In",
};

// Grouped options for the activity-type filter dropdown
const actionFilterGroups: { label: string; actions: string[] }[] = [
  { label: "Created", actions: ["create"] },
  { label: "Edited (name/tracking/details)", actions: ["update", "rename", "edit_tracking", "edit_location"] },
  { label: "Status changes", actions: ["edit_status", "process", "cancel", "restore"] },
  { label: "Picked up / archived", actions: ["archive", "unarchive", "bulk_archive", "bulk_unarchive"] },
  { label: "Photos", actions: ["add_photo", "remove_photo"] },
  { label: "Labels", actions: ["add_label", "remove_label"] },
  { label: "Deleted", actions: ["delete", "bulk_delete"] },
  { label: "Email & tracking sync", actions: ["email_scan", "refresh"] },
  { label: "Gmail & settings", actions: ["gmail_connect", "gmail_disconnect", "settings_update"] },
];

function dateGroupLabel(date: Date): string {
  if (isToday(date)) return "Today";
  if (isYesterday(date)) return "Yesterday";
  return format(date, "EEEE, MMMM d, yyyy");
}

export default function AuditLogsPage() {
  const { user } = useAuth();
  const adminId = user?.role === "admin" ? user.id : undefined;
  // Reset the filters and all previously seen people with the package profile.
  return <ActivityLog key={adminId} adminId={adminId} />;
}

function ActivityLog({ adminId }: { adminId?: string }) {
  const [, navigate] = useLocation();

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [userFilter, setUserFilter] = useState<string>("all");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [search, setSearch] = useState<string>("");

  // Keep the account cache key separate from the actual filter parameters.
  const url = useMemo(() => {
    const params = new URLSearchParams();
    if (actionFilter !== "all") {
      const group = actionFilterGroups.find((g) => g.label === actionFilter);
      params.set("action", group ? group.actions.join(",") : actionFilter);
    }
    if (userFilter !== "all") params.set("userId", userFilter);
    if (startDate) params.set("startDate", new Date(startDate + "T00:00:00").toISOString());
    if (endDate) params.set("endDate", new Date(endDate + "T23:59:59").toISOString());
    if (search.trim()) params.set("search", search.trim());
    params.set("limit", "500");
    const qs = params.toString();
    return `/api/admin/audit-logs${qs ? `?${qs}` : ""}`;
  }, [actionFilter, userFilter, startDate, endDate, search]);

  const { data: logs = [], isLoading, error, refetch, isFetching } = useQuery<AuditLog[]>({
    queryKey: ["/api/admin/audit-logs", adminId, url],
    queryFn: async () => (await apiRequest("GET", url)).json(),
    enabled: !!adminId,
    refetchOnMount: "always",
    staleTime: 0,
  });

  // The authorized feed includes each actor. Retain just these options as
  // filters change so an empty result cannot erase the selected person's name.
  const [actors, setActors] = useState(() => new Map<string, { name: string; email?: string }>());
  useEffect(() => {
    if (!adminId || !logs.length) return;
    setActors(previous => {
      const next = new Map(previous);
      for (const { userId, userName, userEmail } of logs) {
        if (!userId) continue;
        const email = userEmail?.trim() || next.get(userId)?.email;
        const name = userName?.trim() || email || next.get(userId)?.name || "Unknown user";
        next.set(userId, { name, email });
      }
      return next;
    });
  }, [adminId, logs]);
  const users = useMemo(() => {
    const counts = new Map<string, number>();
    actors.forEach(({ name }) => counts.set(name, (counts.get(name) ?? 0) + 1));
    return [...actors].map(([id, { name, email }]) => ({
      id,
      label: counts.get(name) === 1 ? name : `${name} · ${email || id.slice(0, 8)}`,
    })).sort((a, b) => a.label.localeCompare(b.label));
  }, [actors]);

  const hasActiveFilters =
    actionFilter !== "all" || userFilter !== "all" || !!startDate || !!endDate || !!search.trim();

  const clearFilters = () => {
    setActionFilter("all");
    setUserFilter("all");
    setStartDate("");
    setEndDate("");
    setSearch("");
  };

  // Group logs by day for readability
  const groupedLogs = useMemo(() => {
    const groups: { label: string; logs: AuditLog[] }[] = [];
    let currentLabel = "";
    for (const log of logs) {
      const label = dateGroupLabel(new Date(log.createdAt));
      if (label !== currentLabel) {
        groups.push({ label, logs: [log] });
        currentLabel = label;
      } else {
        groups[groups.length - 1].logs.push(log);
      }
    }
    return groups;
  }, [logs]);

  if (!adminId) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardContent className="pt-6 text-center">
            <ShieldAlert className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h2 className="text-lg font-semibold mb-2">Access Denied</h2>
            <p className="text-muted-foreground mb-4">
              Only administrators can view the activity log.
            </p>
            <Button onClick={() => navigate("/")} data-testid="button-go-home">
              Go Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const renderDetails = (log: AuditLog) => {
    const details = log.details || "";
    const label = actionLabels[log.action] || log.action;

    if (details.includes("|")) {
      // One or more package entries: "name|tracking|summary", joined by ", "
      const parts = details.split(", ").map((item) => {
        const [name, tracking, summary] = item.split("|");
        return { name, tracking, summary };
      });
      return (
        <div className="space-y-2">
          {parts.map((pkg, idx) => (
            <div key={idx}>
              <p className="text-sm font-medium" data-testid={`log-name-${log.id}-${idx}`}>
                {pkg.name}
              </p>
              {pkg.tracking && (
                <p className="text-xs text-muted-foreground font-mono">{pkg.tracking}</p>
              )}
              {pkg.summary && (
                <p className="text-sm text-foreground/80 mt-0.5">{packageLocationText(pkg.summary)}</p>
              )}
            </div>
          ))}
        </div>
      );
    }

    return (
      <p className="text-sm break-words" data-testid={`log-details-${log.id}`}>
        {packageLocationText(details) || `${label} ${log.entityType}`}
      </p>
    );
  };

  return (
    <div className="min-h-dvh bg-background">

      <main className="container mx-auto px-4 py-6 max-w-3xl">
        <PageHeader
          title="Activity log"
          testId="text-audit-logs-title"
          description="A complete, in-depth record of every action taken in the app."
          actions={
            <Button variant="outline" size="icon" onClick={() => refetch()} disabled={isFetching} aria-label="Refresh" data-testid="button-refresh-logs">
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            </Button>
          }
        />

        <PageTools search={<div className="relative flex w-full min-w-0 items-center">
          <Search aria-hidden className="absolute left-3 size-4 text-muted-foreground" />
          <Input type="search" aria-label="Search activity log" placeholder="Search activity" leadingIconInset
            value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-search-logs" />
        </div>} />

        {/* Filters */}
        <Card className="mb-4">
          <CardContent className="space-y-3 p-3 sm:p-5">
            <div className="flex items-center justify-between">
              <Button surface="cell" type="button" aria-expanded={filtersOpen} aria-controls="activity-filters"
                className="flex min-h-10 items-center gap-2 text-sm font-medium text-primary sm:hidden"
                onClick={() => setFiltersOpen(v => !v)}>
                <Filter className="size-4" /> {filtersOpen ? "Hide filters" : "Filters"}
                {hasActiveFilters && <span className="text-xs">Active</span>}
              </Button>
              <span className="hidden text-sm font-medium sm:block">Filters</span>
              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1"
                  onClick={clearFilters}
                  data-testid="button-clear-filters"
                >
                  <X className="h-3.5 w-3.5" />
                  Clear
                </Button>
              )}
            </div>

            <div id="activity-filters" className={`${filtersOpen ? "grid" : "hidden"} sm:grid grid-cols-2 gap-3 [&>*]:min-w-0 [&_input]:min-w-0 max-[370px]:grid-cols-1`}>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Activity type</Label>
                <Select value={actionFilter} onValueChange={setActionFilter}>
                  <SelectTrigger aria-label="Activity type" data-testid="select-action-filter">
                    <SelectValue placeholder="All activity" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All activity</SelectItem>
                    {actionFilterGroups.map((g) => (
                      <SelectItem key={g.label} value={g.label}>
                        {g.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Who</Label>
                <Select value={userFilter} onValueChange={setUserFilter}>
                  <SelectTrigger aria-label="Who" data-testid="select-user-filter">
                    <SelectValue placeholder="Anyone" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Anyone</SelectItem>
                    {users.map(({ id, label }) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">From date</Label>
                <Input
                  type="date"
                  value={startDate}
                  max={endDate || undefined}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="From date"
                  data-testid="input-start-date"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">To date</Label>
                <Input
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="To date"
                  data-testid="input-end-date"
                />
              </div>
            </div>

          </CardContent>
        </Card>

        {/* Results */}
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-muted-foreground" data-testid="text-results-count">
            {isLoading ? "Loading…" : `${logs.length} ${logs.length === 1 ? "entry" : "entries"}`}
          </h2>
        </div>

        {isLoading ? (
          <Card>
            <CardContent className="pt-6 space-y-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="flex items-start gap-3">
                  <Skeleton className="h-10 w-10 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : error ? (
          <Card>
            <CardContent className="pt-6">
              <p className="text-sm text-destructive text-center py-8" data-testid="audit-logs-error">
                Failed to load activity log. Please try again later.
              </p>
            </CardContent>
          </Card>
        ) : logs.length === 0 ? (
          <Card>
            <CardContent className="pt-6">
              <p className="text-sm text-muted-foreground text-center py-8">
                {hasActiveFilters
                  ? "No activity matches your filters."
                  : "No activity recorded yet."}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {groupedLogs.map((group) => (
              <div key={group.label}>
                <h3 className="text-xs font-semibold text-muted-foreground mb-2 px-1">
                  {group.label}
                </h3>
                <Card>
                  <CardContent className="pt-6">
                    <div className="divide-y divide-border">
                      {group.logs.map((log) => {
                        const Icon = actionIcons[log.action] || EditIcon;
                        const colorClass = actionColors[log.action] || actionColors.update;
                        const label = actionLabels[log.action] || log.action;

                        return (
                          <div
                            key={log.id}
                            className="flex items-start gap-3 py-4 first:pt-0"
                            data-testid={`audit-log-${log.id}`}
                          >
                            <div
                              className={`mt-0.5 flex flex-shrink-0 ${colorClass}`}
                            >
                              <Icon className="h-4 w-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 mb-1">
                                <Badge variant="outline">
                                  {label}
                                </Badge>
                                <span
                                  className="text-xs text-muted-foreground"
                                  title={format(new Date(log.createdAt), "PPpp")}
                                >
                                  {formatDistanceToNow(new Date(log.createdAt), { addSuffix: true })}
                                </span>
                              </div>
                              {renderDetails(log)}
                              <p className="text-xs text-muted-foreground mt-1.5">
                                by{" "}
                                <span className="font-medium text-foreground/70">
                                  {log.userName || log.userEmail || "Unknown user"}
                                </span>
                                {" · "}
                                {format(new Date(log.createdAt), "h:mm a")}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
