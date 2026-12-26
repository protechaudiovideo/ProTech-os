import { PageTools } from "@/shell/PageTools";
import { LoadError } from '@/components/load-error';
import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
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
import { cn } from "@/pages/inventory-app/lib/utils";
import { useAuth } from "@/pages/inventory-app/lib/auth";
import type { AuditLog, User as UserType } from "@shared/schema/inventory";

const actionColors: Record<string, string> = {
  created: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  updated: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  deleted: "bg-red-500/10 text-red-600 dark:text-red-400",
  voice_add: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
  voice_remove: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
  voice_set: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
  voice_status: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
};

const actionVerbs: Record<string, string> = {
  created: "created",
  updated: "updated",
  deleted: "deleted",
  voice_add: "added via voice",
  voice_remove: "removed via voice",
  voice_set: "set via voice",
  voice_status: "status changed via voice",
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
  
  const { data: logs, isLoading, error, refetch } = useQuery<(AuditLog & { userName: string })[]>({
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

  return (
    <>
      <div className="flex-1 md:overflow-y-auto md:pb-20 lg:pb-6">
        <div className="p-4 lg:p-6 space-y-4">
          <PageTools action={
            <Button variant="outline" onClick={handleExport} data-testid="button-export-csv">
              <Download className="w-4 h-4 mr-2" />
              Export CSV
            </Button>
          } />

          <details className="rounded-xl border bg-card px-3">
            <summary className="cursor-pointer py-3 text-sm font-medium">
              Filters · {[dateFrom && format(dateFrom, "'From' MMM d"), dateTo && format(dateTo, "'to' MMM d"),
                selectedUser !== "all" && users?.find(u => u.id === selectedUser)?.name].filter(Boolean).join(" · ") || "All activity"}
            </summary>
            <div className="flex flex-wrap gap-3 pb-3 max-sm:[&>button]:w-full">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="w-[180px] justify-start" data-testid="button-date-from">
                  <CalendarIcon className="w-4 h-4 mr-2" />
                  {dateFrom ? format(dateFrom, "MMM d, yyyy") : "From date"}
                </Button>
              </PopoverTrigger>
              <PopoverContent inset="none" className="w-auto" align="start">
                <Calendar
                  mode="single"
                  selected={dateFrom}
                  onSelect={setDateFrom}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="w-[180px] justify-start" data-testid="button-date-to">
                  <CalendarIcon className="w-4 h-4 mr-2" />
                  {dateTo ? format(dateTo, "MMM d, yyyy") : "To date"}
                </Button>
              </PopoverTrigger>
              <PopoverContent inset="none" className="w-auto" align="start">
                <Calendar
                  mode="single"
                  selected={dateTo}
                  onSelect={setDateTo}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            {isAdmin && users && (
              <Select value={selectedUser} onValueChange={setSelectedUser}>
                <SelectTrigger className="w-[180px]" aria-label="Filter by user" data-testid="select-user-filter">
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All users</SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {(dateFrom || dateTo || selectedUser !== "all") && (
              <Button
                variant="ghost"
                onClick={() => {
                  setDateFrom(undefined);
                  setDateTo(undefined);
                  setSelectedUser("all");
                }}
                data-testid="button-clear-filters"
              >
                Clear filters
              </Button>
            )}
            </div>
          </details>

          {error && <LoadError label="inventory activity" error={error} retry={() => void refetch()} />}
          {isLoading && (
            <div className="space-y-3">
              {[1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
          )}

          {!isLoading && logs && logs.length > 0 && (
            <div className="space-y-3">
              {logs.map((log) => {
                const changes = getChangedFields(
                  log.beforeValues as Record<string, unknown> | null,
                  log.afterValues as Record<string, unknown> | null
                );
                const verb = actionVerbs[log.action] || log.action;
                const timestamp = format(new Date(log.createdAt), "MMM d, yyyy 'at' h:mm a");

                return (
                  <Card key={log.id} className="overflow-hidden" data-testid={`card-log-${log.id}`}>
                    <CardContent className="p-4">
                      <div
                        className="flex items-start justify-between gap-4 cursor-pointer"
                        onClick={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <Avatar className="w-9 h-9 flex-shrink-0">
                            <AvatarFallback className="text-xs">
                              {log.userName?.charAt(0) || "?"}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="text-sm">
                              <span className="font-medium">{log.userName || "Unknown"}</span>
                              {" "}
                              <Badge
                                variant="outline"
                                className={cn("capitalize mx-1", actionColors[log.action] || "")}
                              >
                                {verb}
                              </Badge>
                              {" "}
                              <span className="text-muted-foreground capitalize">{log.entityType}:</span>
                              {" "}
                              <span className="font-medium">"{log.entityName}"</span>
                            </p>
                            {log.locationPath && (
                              <p className="text-xs text-muted-foreground mt-0.5">
                                in {log.locationPath}
                              </p>
                            )}
                            <p className="text-xs text-muted-foreground mt-1">
                              {timestamp}
                            </p>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="flex-shrink-0"
                          aria-label={`Activity details for ${log.entityName || log.entityType}, ${timestamp}`}
                          aria-expanded={expandedLog === log.id}
                        >
                          {expandedLog === log.id ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </Button>
                      </div>

                      {expandedLog === log.id && (
                        <div className="mt-4 pt-4 border-t">
                          {changes.length > 0 ? (
                            <div className="space-y-1.5">
                              {changes.map((change, idx) => (
                                <div key={idx} className="text-sm flex flex-wrap items-baseline gap-x-2">
                                  <span className="font-medium text-muted-foreground">
                                    {change.label}:
                                  </span>
                                  <span className="text-foreground/70">{change.before}</span>
                                  <ArrowRight className="w-3 h-3 text-muted-foreground flex-shrink-0 inline-block" />
                                  <span className="text-foreground">{change.after}</span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground">No changes recorded.</p>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          {!isLoading && !error && (!logs || logs.length === 0) && (
            <Card>
              <CardContent className="p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-muted mx-auto flex items-center justify-center mb-4">
                  <FileText className="w-8 h-8 text-muted-foreground" />
                </div>
                <h3 className="font-medium text-lg">No logs found</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Activity will appear here when changes are made
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

export { LogsPage as LogsPageContent };
