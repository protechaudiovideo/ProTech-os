import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, ListGroup, PageHeader } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  FileText,
  Download,
  CalendarIcon,
  ChevronDown,
  ChevronUp,
  ArrowRight,
} from "lucide-react";
import { format } from "date-fns";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import type { AuditLog, User as UserType } from "@shared/schema/inventory";

const actionVerbs: Record<string, string> = {
  created: "added",
  updated: "changed",
  deleted: "deleted",
  moved: "moved",
  split: "split",
  batch_updated: "changed (batch)",
  uploaded_image: "added a photo to",
  deleted_image: "removed the photo of",
  voice_add: "added via voice",
  voice_remove: "removed via voice",
  voice_set: "set via voice",
  voice_status: "changed the status via voice",
};

interface FieldChange {
  label: string;
  before: string;
  after: string;
}

function normalizeValue(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function formatDisplayValue(value: string | null, fieldKey: string): string {
  if (value === null) return "(blank)";
  
  const enumFields = ["category", "consumableStatus", "role"];
  if (enumFields.includes(fieldKey)) {
    return value
      .split(/[-_]/)
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }
  
  return value;
}

function formatFieldLabel(field: string): string {
  return field
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .trim()
    .split(" ")
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function getChangedFields(before: Record<string, unknown> | null, after: Record<string, unknown> | null): FieldChange[] {
  const changes: FieldChange[] = [];
  
  const ignoredFields = ["id", "createdAt", "updatedAt", "sortOrder", "deferAlerts", "transcript", "parsedCommand", "statusChange", "quantityChange"];

  if (!after || Object.keys(after).length === 0) {
    return [];
  }

  for (const key of Object.keys(after)) {
    if (ignoredFields.includes(key)) continue;

    const beforeNorm = normalizeValue(before?.[key]);
    const afterNorm = normalizeValue(after[key]);

    if (beforeNorm === afterNorm) continue;

    changes.push({
      label: formatFieldLabel(key),
      before: formatDisplayValue(beforeNorm, key),
      after: formatDisplayValue(afterNorm, key),
    });
  }

  return changes.sort((a, b) => a.label.localeCompare(b.label));
}

export default function LogsPage() {
  const { user } = useAuth();
  const [dateFrom, setDateFrom] = useState<Date | undefined>();
  const [dateTo, setDateTo] = useState<Date | undefined>();
  const [selectedUser, setSelectedUser] = useState<string>("all");
  const [expandedLog, setExpandedLog] = useState<string | null>(null);

  const isAdmin = user?.role === "admin";

  const logsFilters = {
    startDate: dateFrom?.toISOString(),
    endDate: dateTo?.toISOString(),
    userId: selectedUser !== "all" ? selectedUser : undefined,
  };
  
  const { data: logs, isLoading } = useQuery<(AuditLog & { userName: string })[]>({
    queryKey: ["/api/audit-logs", logsFilters],
    refetchOnMount: "always",
  });

  const { data: users } = useQuery<UserType[]>({
    queryKey: ["/api/users"],
    enabled: isAdmin,
  });

  const handleExport = async () => {
    const params = new URLSearchParams();
    if (dateFrom) params.set("from", dateFrom.toISOString());
    if (dateTo) params.set("to", dateTo.toISOString());
    if (selectedUser !== "all") params.set("userId", selectedUser);

    const res = await inventoryFetch(`/api/audit-logs/export?${params.toString()}`, {
      credentials: "include",
    });
    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-logs-${format(new Date(), "yyyy-MM-dd")}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const hasFilters = !!(dateFrom || dateTo || selectedUser !== "all");
  const clearFilters = () => {
    setDateFrom(undefined);
    setDateTo(undefined);
    setSelectedUser("all");
  };

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="page-inventory-logs">
      <PageHeader
        title="Activity"
        description="Every change to stock, folders and locations, newest first (the latest 500)."
        actions={<Button variant="outline" className="min-h-11 md:min-h-9" onClick={handleExport} data-testid="button-export-csv"><Download />Export CSV</Button>}
      />

      <div className="flex flex-wrap gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="min-h-11 justify-start md:min-h-9" data-testid="button-date-from">
              <CalendarIcon />
              {dateFrom ? format(dateFrom, "MMM d, yyyy") : "From date"}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar mode="single" selected={dateFrom} onSelect={setDateFrom} initialFocus />
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="min-h-11 justify-start md:min-h-9" data-testid="button-date-to">
              <CalendarIcon />
              {dateTo ? format(dateTo, "MMM d, yyyy") : "To date"}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar mode="single" selected={dateTo} onSelect={setDateTo} initialFocus />
          </PopoverContent>
        </Popover>
        {isAdmin && users && (
          <Select value={selectedUser} onValueChange={setSelectedUser}>
            <SelectTrigger className="h-11 w-[180px] md:h-9" data-testid="select-user-filter">
              <SelectValue placeholder="All users" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All users</SelectItem>
              {users.map((u) => (
                <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {hasFilters && (
          <Button variant="ghost" className="min-h-11 text-brand md:min-h-9" onClick={clearFilters} data-testid="button-clear-filters">Clear filters</Button>
        )}
      </div>

      {isLoading ? (
        <div className="mt-4 space-y-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
      ) : logs && logs.length > 0 ? (
        <ListGroup title={`${logs.length} change${logs.length === 1 ? "" : "s"}`} testId="list-logs">
          {logs.map((log) => {
            const changes = getChangedFields(log.beforeValues as Record<string, unknown> | null, log.afterValues as Record<string, unknown> | null);
            const verb = actionVerbs[log.action] || log.action.replace(/_/g, " ");
            const open = expandedLog === log.id;
            return (
              <li key={log.id} className="block" data-testid={`card-log-${log.id}`}>
                <button
                  type="button"
                  onClick={() => setExpandedLog(open ? null : log.id)}
                  aria-expanded={open}
                  className="flex min-h-11 w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-sunk/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                >
                  <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-sunk text-small font-semibold text-ink-muted">
                    {log.userName?.charAt(0) || "?"}
                  </span>
                  <span className="block min-w-0 flex-1">
                    <span className="block truncate text-[15px] leading-[22px] text-ink">
                      <span className="font-semibold">{log.userName || "Unknown"}</span> {verb} {log.entityName ? <span className="font-semibold">{log.entityName}</span> : log.entityType}
                    </span>
                    <span className="block truncate text-small text-ink-muted">
                      {[log.locationPath, format(new Date(log.createdAt), "MMM d, yyyy, h:mm a")].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {open ? <ChevronUp aria-hidden className="size-4 shrink-0 text-ink-muted" /> : <ChevronDown aria-hidden className="size-4 shrink-0 text-ink-muted" />}
                </button>
                {open && (
                  <div className="border-t border-line bg-surface-sunk/40 px-4 py-3">
                    {changes.length > 0 ? (
                      <dl className="space-y-1">
                        {changes.map((change, idx) => (
                          <div key={idx} className="flex flex-wrap items-baseline gap-x-2 text-small">
                            <dt className="font-semibold text-ink-muted">{change.label}</dt>
                            <dd className="flex flex-wrap items-baseline gap-x-2 text-ink">
                              <span className="text-ink-muted">{change.before}</span>
                              <ArrowRight aria-hidden className="inline-block size-3 shrink-0 text-ink-muted" />
                              <span>{change.after}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="text-small text-ink-muted">No field changes recorded.</p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ListGroup>
      ) : (
        <EmptyState
          className="mt-4 rounded-xl border border-line bg-surface"
          icon={FileText}
          title={hasFilters ? "No changes in this range" : "No activity yet"}
          description={hasFilters ? undefined : "Every change to stock, folders and locations is recorded here as it happens."}
          onClearFilter={hasFilters ? clearFilters : undefined}
        />
      )}
    </div>
  );
}

export { LogsPage as LogsPageContent };
