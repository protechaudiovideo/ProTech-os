import { PageTools } from "@/shell/PageTools";
import { EditIcon } from "@/components/ds/edit-icon";
import { packageLocationText } from "../lib/package-location";
import { useState, useMemo, useEffect, type ComponentType } from "react";
import { useAuth } from "@/pages/protrack-app/hooks/useAuth";
import { apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { FieldStack } from "@/components/ui/field-stack";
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
import { format, isToday, isYesterday } from "date-fns";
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
  Undo2,
} from "lucide-react";
import { useLocation } from "wouter";

interface AuditLog {
  id: string;
  userId: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: string;
  source?: "app" | "mcp";
  packageName?: string | null;
  photoCount?: number | null;
  isReturn?: boolean | null;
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
  mark_return: Undo2,
  undo_return: RotateCcw,
};

const actionLabels: Record<string, string> = {
  create: "Created", update: "Updated", rename: "Renamed", edit_tracking: "Edited tracking",
  edit_location: "Changed location", edit_status: "Changed status", delete: "Deleted",
  archive: "Picked up", unarchive: "Unarchived", process: "Processed", cancel: "Canceled",
  restore: "Restored", add_photo: "Added photo", remove_photo: "Removed photo",
  add_label: "Added label", remove_label: "Removed label", bulk_archive: "Picked up packages",
  bulk_delete: "Deleted packages", bulk_process: "Processed packages", bulk_unarchive: "Unarchived packages",
  email_scan: "Scanned email", refresh: "Refreshed tracking", gmail_connect: "Connected Gmail",
  gmail_disconnect: "Disconnected Gmail", settings_update: "Updated settings", login: "Signed in",
  mark_return: "Marked as a return", undo_return: "Removed from returns",
};

const actionFilterGroups = [
  { label: "Processed", actions: ["process", "bulk_process"] },
  { label: "Returns", actions: ["mark_return", "undo_return"] },
  { label: "Photos", actions: ["add_photo", "remove_photo"] },
  { label: "Picked up / archived", actions: ["archive", "unarchive", "bulk_archive", "bulk_unarchive"] },
  { label: "MCP activity", actions: ["mcp"] },
  { label: "Created", actions: ["create"] },
  { label: "Edited", actions: ["update", "rename", "edit_tracking", "edit_location"] },
  { label: "Status changes", actions: ["edit_status", "process", "bulk_process", "cancel", "restore"] },
  { label: "Labels", actions: ["add_label", "remove_label"] },
  { label: "Deleted", actions: ["delete", "bulk_delete"] },
  { label: "Email & tracking sync", actions: ["email_scan", "refresh"] },
  { label: "Gmail & settings", actions: ["gmail_connect", "gmail_disconnect", "settings_update"] },
];

function actionOf(log: AuditLog) {
  return log.isReturn == null ? log.action : log.isReturn ? "mark_return" : "undo_return";
}

function isMcp(log: AuditLog) {
  return log.source === "mcp" || log.details === "MCP operation";
}

// Keep handoffs and photo changes visible even when an automation made them.
// Bound a burst by its first timestamp so it cannot span a whole busy day.
const routineActions = new Set(["update", "create", "rename", "edit_tracking", "edit_location", "refresh", "email_scan", "add_label", "remove_label"]);
function canGroup(first: AuditLog, next: AuditLog) {
  return isMcp(first) && isMcp(next) && !!first.userId && first.userId === next.userId &&
    routineActions.has(actionOf(first)) && routineActions.has(actionOf(next)) &&
    Math.abs(Date.parse(first.createdAt) - Date.parse(next.createdAt)) <= 5 * 60_000;
}

function actionText(log: AuditLog) {
  const action = actionOf(log);
  const label = actionLabels[action] || action.replaceAll("_", " ");
  if (!isMcp(log) || log.isReturn != null) return label;
  if (log.details && log.details !== "MCP operation") return log.details;
  return ["create", "update", "delete"].includes(action) ? label + " " + log.entityType.replaceAll("_", " ") : label;
}

function EventTime({ log }: { log: AuditLog }) {
  const date = new Date(log.createdAt);
  return <time dateTime={log.createdAt} title={format(date, "PPpp")} className="shrink-0 text-small font-normal tabular-nums text-ink-muted">
    {format(date, "h:mm a")}
  </time>;
}

// Current bulk rows use newlines. Legacy rows only separated entries with
// commas, also common inside a name. Wait for the tracking field first.
function packageRows(action: string, details: string) {
  if (!action.startsWith("bulk_")) return [details];
  if (details.includes("\n")) return details.split("\n");
  const rows: string[] = [];
  for (const part of details.split(", ")) {
    const last = rows.length - 1;
    if (last < 0 || rows[last].includes("|")) rows.push(part);
    else rows[last] += ", " + part;
  }
  return rows;
}

function EventDetails({ log }: { log: AuditLog }) {
  const details = log.details || "";
  if (!isMcp(log) && details.includes("|")) {
    const items = packageRows(log.action, details);
    return <div className="space-y-1">
      {items.map((item, index) => {
        const [name, tracking, ...rest] = item.split("|");
        const summary = packageLocationText(rest.join("|"));
        return <div key={index}>
          <p className="text-control">
            <span data-testid={`log-name-${log.id}-${index}`}>{name}</span>
            {tracking && <span className="text-small tabular-nums text-ink-muted"> · {tracking}</span>}
          </p>
          {summary && summary !== actionText(log) && <p className="text-small text-ink-muted">{summary}</p>}
        </div>;
      })}
    </div>;
  }
  const text = isMcp(log) || log.isReturn != null ? log.packageName : packageLocationText(details) || log.packageName;
  return text ? <p className="text-control" data-testid={`log-details-${log.id}`}>{text}</p> : null;
}

function EventRow({ log, actor }: { log: AuditLog; actor: string }) {
  const action = actionOf(log);
  const Icon = actionIcons[action] || Activity;
  const handoff = log.photoCount != null || ["mark_return", "archive", "process"].includes(action);
  const photos = log.photoCount;
  return (
    <div className="flex items-start gap-2 py-3" data-testid={`audit-log-${log.id}`}>
      <Icon className={`mt-0.5 size-icon shrink-0 ${action === "process" ? "text-ok" : "text-ink-muted"}`} />
      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-row font-semibold">{actionText(log)}</span>
          <EventTime log={log} />
        </div>
        <EventDetails log={log} />
        <p className="text-small text-ink-muted">
          <span className="font-medium text-ink">{actor}</span>{isMcp(log) && " via MCP"}
          {handoff && <> · <span className={photos === 0 ? "font-medium text-warn" : undefined}>
            {photos == null ? "Photo count unknown" : photos === 0 ? "No photos" : photos === 1 ? "1 photo" : `${photos} photos`}
          </span></>}
        </p>
      </div>
    </div>
  );
}

function ActivityGroup({ logs, actor }: { logs: AuditLog[]; actor: string }) {
  const first = logs[0];
  if (logs.length === 1) return <EventRow log={first} actor={actor} />;
  const changes = [...new Set(logs.map(actionText))];
  return (
    <details data-testid={`audit-group-${first.id}`}>
      <DisclosureSummary density="row">
        <span className="flex items-start gap-2">
          <ClipboardList className="mt-0.5 size-icon shrink-0 text-ink-muted" />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-row font-semibold">{logs.length} changes via MCP</span>
              <EventTime log={first} />
            </span>
            <span className="mt-1 block text-small font-normal text-ink-muted">
              <span className="font-medium text-ink">{actor}</span> · {changes.slice(0, 2).join(" · ")}
              {changes.length > 2 && ` +${changes.length - 2} more`}
            </span>
          </span>
        </span>
      </DisclosureSummary>
      <div className="ml-6 divide-y divide-line border-t border-line">
        {logs.map(log => <EventRow key={log.id} log={log} actor={actor} />)}
      </div>
    </details>
  );
}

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
    if (endDate) params.set("endDate", new Date(endDate + "T23:59:59.999").toISOString());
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

  const actorLabels = useMemo(() => new Map(users.map(user => [user.id, user.label])), [users]);
  const groupedLogs = useMemo(() => {
    const days: { label: string; groups: AuditLog[][] }[] = [];
    for (const log of logs) {
      const label = dateGroupLabel(new Date(log.createdAt));
      let day = days.at(-1);
      if (day?.label !== label) {
        day = { label, groups: [] };
        days.push(day);
      }
      const previous = day.groups.at(-1);
      if (previous && canGroup(previous[0], log)) previous.push(log);
      else day.groups.push([log]);
    }
    return days;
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

  return (
    <div className="bg-background">
      <main className="mx-auto max-w-3xl px-4 py-3">
        <PageHeader title="Activity log" testId="text-audit-logs-title" />
        <PageTools search={<div className="relative flex w-full min-w-0 items-center">
          <Search aria-hidden className="absolute left-3 size-4 text-muted-foreground" />
          <Input type="search" aria-label="Search activity log" placeholder="Search activity" leadingIconInset
            value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-search-logs" />
        </div>}
          secondaryAction={<>
            <Button variant={filtersOpen || hasActiveFilters ? "secondary" : "outline"} size="icon"
              aria-label="Filters" title="Filters" aria-expanded={filtersOpen} aria-controls="activity-filters"
              onClick={() => setFiltersOpen(open => !open)} data-testid="button-activity-filters">
              <Filter />
            </Button>
            <Button variant="outline" size="icon" onClick={() => refetch()} disabled={isFetching} aria-label="Refresh" data-testid="button-refresh-logs">
              <RefreshCw className={isFetching ? "motion-safe:animate-spin" : undefined} />
            </Button>
          </>}
        />

        <div id="activity-filters" className={filtersOpen ? "mb-3 grid grid-cols-1 min-[370px]:grid-cols-2 xl:grid-cols-4 gap-3" : "hidden"}>
          <FieldStack>
            <Label htmlFor="activity-action" className="text-small text-ink-muted">Activity type</Label>
            <Select value={actionFilter} onValueChange={setActionFilter}>
              <SelectTrigger id="activity-action" aria-label="Activity type" data-testid="select-action-filter">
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
          </FieldStack>

          <FieldStack>
            <Label htmlFor="activity-who" className="text-small text-ink-muted">Who</Label>
            <Select value={userFilter} onValueChange={setUserFilter}>
              <SelectTrigger id="activity-who" aria-label="Who" data-testid="select-user-filter">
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
          </FieldStack>

          <FieldStack>
            <Label htmlFor="activity-start" className="text-small text-ink-muted">From date</Label>
            <Input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(e) => setStartDate(e.target.value)}
              id="activity-start" aria-label="From date"
              data-testid="input-start-date"
            />
          </FieldStack>

          <FieldStack>
            <Label htmlFor="activity-end" className="text-small text-ink-muted">To date</Label>
            <Input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              id="activity-end" aria-label="To date"
              data-testid="input-end-date"
            />
          </FieldStack>
        </div>

        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-muted-foreground" data-testid="text-results-count">
            {isLoading ? "Loading…" : `${logs.length === 500 ? "Latest " : ""}${logs.length} ${logs.length === 1 ? "entry" : "entries"}`}
          </h2>
          {hasActiveFilters && (
            <Button variant="link" size="inline" onClick={clearFilters} data-testid="button-clear-filters">
              Clear filters
            </Button>
          )}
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
          <div className="space-y-4">
            {groupedLogs.map(day => (
              <section key={day.label}>
                <h3 className="mb-2 text-small font-semibold text-ink-muted">{day.label}</h3>
                <Card density="compact">
                  <div className="divide-y divide-line px-3">
                    {day.groups.map(group => {
                      const first = group[0];
                      const actor = actorLabels.get(first.userId) || first.userName || first.userEmail || "Unknown user";
                      return <ActivityGroup key={first.id} logs={group} actor={actor} />;
                    })}
                  </div>
                </Card>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
