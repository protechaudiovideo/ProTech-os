import { lunchSummary, useLunches } from "../../components/paid-lunch";
import { Checkbox } from '@/components/ui/checkbox';
import { PageHeader } from '@/components/page-chrome';
import { useState, useEffect, useRef } from "react";
import { isSubcontractor, workerLabel, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { LocationBadge } from "@/pages/timeclock-app/components/location-badge";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { FieldDayReview } from "../../components/field-day-review";
import { InvoiceHours } from "../../components/invoice-hours";
import { ReportWorkerPicker } from "../../components/report-workers";
import { ManualEntryDialog } from "@/pages/timeclock-app/components/manual-entry-dialog";
import { ProjectSelector } from "@/pages/timeclock-app/components/project-selector";
import { Download, FileBarChart, Users, Building2, Laptop, HardHat, Wrench, Car, Clock, MapPin, ExternalLink, DollarSign, ChevronLeft, ChevronRight, ChevronDown, Calendar as CalendarIcon, Plus, X, Trash2 } from "lucide-react";
import { displayAddress } from "@shared/timeclock/location-address";
import { nearbyEntries } from "@shared/timeclock/nearby-entries";
import { getLocationLabel, formatDate, formatHours, formatDuration, calculateDuration, cn } from "@/pages/timeclock-app/lib/utils";
import { apiRequest, clockAction, queryClient, timeclockFetch } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { TimeEntryWithProject as Entry, User, ManualEntryInput, Project } from "@shared/schema/timeclock";
import { computeDriveExclusions } from "@shared/timeclock/drive-time";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";
import { Link } from "wouter";
import { getAnchoredPayrollPeriod, getPayrollWeekRange, getPayrollDateKey, easternDateTime } from "@shared/timeclock/payroll-period";

type ProjectCheck = {
  address: string | null;
  status: "near" | "outside" | "unknown";
  distanceMiles?: number | null;
  detectedAddress?: string | null;
};
type TimeEntryWithProject = Entry & { projectCheck?: ProjectCheck; reportVersion?: string };

function addressTone(status?: ProjectCheck["status"]) {
  if (status === "outside") return "text-yellow-700 dark:text-yellow-400";
  if (status === "near") return "text-green-700 dark:text-green-400";
  return "text-muted-foreground";
}

function street(address?: string | null) {
  return displayAddress(address)?.split(/[,\n]/)[0].trim() ?? "";
}

function displayStreet(entry: TimeEntryWithProject) {
  const check = entry.projectCheck;
  if (check?.status === "outside") return street(check.detectedAddress || check.address);
  return street(check?.address || entry.address || entry.project?.address);
}

function invoiceLabel(entry: TimeEntryWithProject) {
  if (!entry.isManual || !entry.notes?.startsWith("[Invoice · ")) return null;
  return entry.notes.startsWith("[Invoice · Times on invoice]") ? "Invoice" : "Invoice · Estimated";
}

function pinLabel(entry: TimeEntryWithProject) {
  if (invoiceLabel(entry)) return "Invoice hours · No GPS recorded";
  switch (entry.projectCheck?.status) {
    case "near": return "Within 0.25 mile of project";
    case "outside": return "Over 0.25 mile from project";
    default: return entry.projectId ? "Distance unverified" : "No project to compare";
  }
}

// These rows and the lunch wall times use the same payroll clock. The edit
// form still works in device-local time and sends its original ISO instants.
const easternClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeStyle: "short" });
const reportTime = (value: Date | string) => easternClock.format(new Date(value));
const reportDate = (value: Date | string) => formatDate(keyDate(getPayrollDateKey(value)));
const editingOutsideEastern = Intl.DateTimeFormat().resolvedOptions().timeZone !== "America/New_York";

function ReportAddress({ entry, mobile, onOpen }: {
  entry: TimeEntryWithProject; mobile?: boolean; onOpen: (id: string) => void;
}) {
  const address = displayStreet(entry);
  const label = pinLabel(entry);
  return (
    <Button surface="cell" type="button" onClick={() => onOpen(entry.id)} aria-haspopup="dialog"
      aria-label={`Clock-in details at ${reportTime(entry.clockInTime)} · ${label}`} title={label}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-lg align-middle hover:bg-muted focus-visible:ring-2",
        mobile ? "size-11 -mr-2 -my-2" : "min-h-9 max-w-full gap-1.5 text-left text-sm hover:underline",
        addressTone(entry.projectCheck?.status))}
      data-testid={`link-address-${mobile ? "mobile-" : ""}${entry.id}`}>
      <MapPin aria-hidden className={mobile ? "size-5" : "size-4 shrink-0"} />
      {!mobile && address && <span className="[overflow-wrap:anywhere]">{address}</span>}
    </Button>
  );
}

function ClockInDetails({ entry, entries }: { entry: TimeEntryWithProject; entries: TimeEntryWithProject[] }) {
  const related = invoiceLabel(entry) ? [] : nearbyEntries(entry, entries.filter(e => !invoiceLabel(e)));
  const check = entry.projectCheck;
  const miles = check?.distanceMiles;
  const gps = !entry.isManual && entry.latitude != null && entry.longitude != null &&
    Math.abs(entry.latitude) <= 90 && Math.abs(entry.longitude) <= 180 && !!(entry.latitude || entry.longitude);
  const detected = street(check?.detectedAddress || (!entry.projectId ? entry.address : null));
  const site = street(check?.status === "near" ? check.address : entry.project?.address);
  const location = gps ? `${entry.latitude},${entry.longitude}` : null;
  return (
    <DialogContent className="w-[calc(100vw-2rem)] max-w-sm max-h-[85dvh] overflow-y-auto rounded-xl p-5 grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]">
      <DialogHeader className="text-left pr-6">
        <DialogTitle>Clock-in details</DialogTitle>
        <DialogDescription>{workerLabel(entry.user)} · {reportDate(entry.clockInTime)} · Eastern time</DialogDescription>
      </DialogHeader>
      <section className="space-y-1 rounded-lg bg-muted/60 p-3">
        <div className="text-lg font-semibold tabular-nums">{reportTime(entry.clockInTime)} – {entry.clockOutTime ? reportTime(entry.clockOutTime) : "Active"}</div>
        <p className="text-sm">{entry.project?.name || getLocationLabel(entry.locationType)}{entry.isManual && " · Manual entry"}</p>
        <div className={cn("flex items-center gap-1.5 text-sm font-medium", addressTone(check?.status))}>
          <MapPin className="size-4 shrink-0" />
          {miles != null ? `About ${miles < 0.1 ? Math.round(miles * 5280) + " ft" : miles.toFixed(2) + " mi"} from project` : pinLabel(entry)}
        </div>
      </section>
      {invoiceLabel(entry) && <p className="text-sm">{entry.notes}</p>}
      <dl className="space-y-3 text-sm">
        {site && <div><dt className="text-xs text-muted-foreground">Project address</dt><dd>{site}</dd></div>}
        <div>
          <dt className="text-xs text-muted-foreground">{gps ? "Clock-in location" : "Recorded location"}</dt>
          <dd>{detected || (!gps && street(entry.address)) || (gps ? "GPS pin only" : "No GPS recorded")}</dd>
          {location && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`}
            target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 py-1 text-primary hover:underline">
            Open clock-in pin in Maps <ExternalLink className="size-3.5" />
          </a>}
        </div>
      </dl>
      {related.length > 0 && <section className="space-y-2 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">Other entries around this time</h3>
        {related.map(({ entry: other, kind, gapMinutes }) => (
          <div key={other.id} className="text-sm">
            <p className="font-medium">{other.project?.name || getLocationLabel(other.locationType)}</p>
            <p className="text-xs tabular-nums text-muted-foreground">
              {reportDate(other.clockInTime) !== reportDate(entry.clockInTime) && reportDate(other.clockInTime) + " · "}
              {reportTime(other.clockInTime)} – {other.clockOutTime ? reportTime(other.clockOutTime) : "Active"}
              {displayStreet(other) && " · " + displayStreet(other)}
            </p>
            <p className="mt-0.5 text-xs">{kind === "overlap" ? "Times overlap" : kind === "switch"
              ? (gapMinutes ? `${gapMinutes} min between projects` : "Back-to-back projects")
              : (gapMinutes ? `Clock-ins ${gapMinutes} min apart` : "Clock-ins in the same minute")}</p>
          </div>
        ))}
      </section>}
    </DialogContent>
  );
}

type ReportUser = Pick<User, "id" | "username" | "displayName" | "role" | "driveTimeAllowance"> & WorkerIdentity & { isActive?: boolean };

// ProTech OS (Ben, D-06): Reports use the QuickBooks pay period, two Sunday–Saturday weeks in Eastern time
// anchored 25 Oct 2026 (the paycheck period, TCK-102). The app used Monday periods anchored 8 Jan 2024.
function getPeriodStart(date: Date): Date {
  return getAnchoredPayrollPeriod(date).start;
}

/** The Sunday (YYYY-MM-DD, Eastern) that starts an entry's Sunday–Saturday week. */
function weekKeyOf(value: Date | string): string {
  return getPayrollWeekRange(new Date(value)).weekKey;
}

/** A YYYY-MM-DD key as a local calendar date for display. */
function keyDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** CSV cell: quotes doubled, and cells that a spreadsheet would run as a formula start with ' (audit A-TCK-21). */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

type DayGroup = {
  key: string;
  date: Date;
  entries: TimeEntryWithProject[];
  totalMinutes: number;
  activeCount: number;
};

function groupEntriesByDay(entries: TimeEntryWithProject[], durations: Map<string, number>): DayGroup[] {
  const days: Record<string, DayGroup> = {};
  entries.forEach((entry) => {
    const key = getPayrollDateKey(entry.clockInTime);
    if (!days[key]) {
      days[key] = { key, date: keyDate(key), entries: [], totalMinutes: 0, activeCount: 0 };
    }
    days[key].entries.push(entry);
    if (entry.clockOutTime) {
      days[key].totalMinutes += durations.get(entry.id) || 0;
    } else {
      days[key].activeCount += 1;
    }
  });
  return Object.values(days).sort((a, b) => a.date.getTime() - b.date.getTime());
}

function toLocalDatetimeString(d: Date | string): string {
  const date = new Date(d);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${h}:${min}`;
}

// The controls show minutes, but a saved punch may include seconds and can
// be in the second occurrence of a repeated hour. Preserve untouched values.
function editInstant(value: string, original: Date | string | null) {
  if (!value) return null;
  if (original && value === toLocalDatetimeString(original)) return new Date(original);
  const parsed = new Date(value);
  // A local time in the spring-forward gap silently rolls forward in JS.
  if (!Number.isFinite(+parsed) || toLocalDatetimeString(parsed) !== value) return null;
  if (original) {
    const offsetChange = new Date(original).getTimezoneOffset() - parsed.getTimezoneOffset();
    if (offsetChange) {
      const sameOffset = new Date(+parsed + offsetChange * 60_000);
      if (toLocalDatetimeString(sameOffset) === value) return sameOffset;
    }
  }
  return parsed;
}

function TechnicianLocationsCard({ entries, users }: { entries: TimeEntryWithProject[]; users: ReportUser[] }) {
  const [expandedUser, setExpandedUser] = useState<string | null>(null);

  const normalizeAddress = (addr: string) => addr.trim().toLowerCase().replace(/\s+/g, " ");

  const locationsByUser = entries.reduce((acc, entry) => {
    if (!acc[entry.userId]) acc[entry.userId] = [];
    const address = entry.projectCheck?.status === "outside" ? entry.projectCheck.address : entry.projectCheck?.address || entry.address || entry.project?.address;
    if (address && street(address)) {
      const projectName = entry.project?.name;
      const locationType = entry.locationType;
      const key = (entry.projectCheck?.status ?? "") + normalizeAddress(address);
      const minutes = Math.round(Math.max(0, calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0)));
      const existing = acc[entry.userId].find(l => l.key === key);
      if (existing) {
        existing.visits++;
        existing.totalMinutes += minutes;
        if (projectName && !existing.projects.includes(projectName)) {
          existing.projects.push(projectName);
        }
      } else {
        acc[entry.userId].push({
          key,
          status: entry.projectCheck?.status,
          address,
          projects: projectName ? [projectName] : [],
          locationType,
          visits: 1,
          totalMinutes: minutes,
        });
      }
    }
    return acc;
  }, {} as Record<string, { key: string; status?: ProjectCheck["status"]; address: string; projects: string[]; locationType: string; visits: number; totalMinutes: number }[]>);

  const userIds = Object.keys(locationsByUser).filter(id => locationsByUser[id].length > 0);

  if (userIds.length === 0) {
    return (
      <Card data-testid="card-tech-locations">
        <CardHeader className="pb-2 md:pb-3 p-3 md:p-6">
          <CardTitle className="text-sm md:text-base flex items-center gap-2">
            <MapPin className="h-4 w-4" />
            Site Locations
          </CardTitle>
        </CardHeader>
        <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
          <p className="text-xs md:text-sm text-muted-foreground text-center py-3">No location data</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="card-tech-locations">
      <CardHeader className="pb-2 md:pb-3 p-3 md:p-6">
        <CardTitle className="text-sm md:text-base flex items-center gap-2">
          <MapPin className="h-4 w-4" />
          Site Locations
        </CardTitle>
      </CardHeader>
      <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
        <div className="space-y-2">
          {userIds.map(userId => {
            const user = users.find(u => u.id === userId);
            const locations = locationsByUser[userId].sort((a, b) => b.visits - a.visits);
            const isExpanded = expandedUser === userId;

            return (
              <div key={userId} className="border rounded-md" data-testid={`tech-locations-${userId}`}>
                <Button surface="row"
                  className="justify-between p-2.5 rounded-md hover:bg-muted/50"
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpandedUser(isExpanded ? null : userId)}
                  data-testid={`button-expand-locations-${userId}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Users className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-sm font-medium truncate">
                      {workerLabel(user)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-muted-foreground">
                      {locations.length} {locations.length === 1 ? "site" : "sites"}
                    </span>
                    {isExpanded ? (
                      <ChevronLeft className="h-3.5 w-3.5 text-muted-foreground rotate-90" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground rotate-90" />
                    )}
                  </div>
                </Button>

                {isExpanded && (
                  <div className="px-2.5 pb-2.5 space-y-1.5">
                    {locations.map((loc) => (
                      <div key={loc.key} className="flex items-start gap-2 p-2 rounded bg-muted/30 text-xs" data-testid={`location-item-${loc.key}`}>
                        <MapPin className={cn("h-3.5 w-3.5 shrink-0 mt-0.5", addressTone(loc.status))} />
                        <div className="min-w-0 flex-1">
                          {loc.projects.length > 0 && (
                            <div className="font-medium truncate">{loc.projects.join(", ")}</div>
                          )}
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc.address)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={cn("hover:underline truncate block", addressTone(loc.status))}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {street(loc.address)}
                          </a>
                          <div className="text-muted-foreground mt-0.5">
                            {loc.visits} {loc.visits === 1 ? "visit" : "visits"} · {formatHours(loc.totalMinutes)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminReports({ user: currentUser }: { user: User }) {
  const { toast } = useToast();
  const [periodStart, setPeriodStart] = useState(() => getPeriodStart(new Date()));
  const [selectedUser, setSelectedUser] = useState("");
  const [group, setGroup] = useState<string[]>([]);
  const [draftGroup, setDraftGroup] = useState<string[] | null>(null);
  const includesWorker = (id: string) => selectedUser === "all" || (selectedUser === "group" ? group.includes(id) : id === selectedUser);
  const [workerType, setWorkerType] = useState("all");
  const [showEmpty, setShowEmpty] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [editEntry, setEditEntry] = useState<TimeEntryWithProject | null>(null);
  const [editClockInDate, setEditClockInDate] = useState("");
  const [editClockInTime, setEditClockInTime] = useState("");
  const [editClockOutDate, setEditClockOutDate] = useState("");
  const [editClockOutTime, setEditClockOutTime] = useState("");
  const [editBreakMinutes, setEditBreakMinutes] = useState("");
  const [editAddress, setEditAddress] = useState("");
  const [editLocationType, setEditLocationType] = useState<string>("");
  const [editProjectId, setEditProjectId] = useState<string>("");
  const [editNotes, setEditNotes] = useState("");
  const [selectedLocationType, setSelectedLocationType] = useState<string>("all");
  const [selectedProject, setSelectedProject] = useState<string>("all");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [editError, setEditError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const requestInFlight = useRef<"save" | "delete" | null>(null);
  const editTrigger = useRef<HTMLElement | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const deleteCancel = useRef<HTMLButtonElement | null>(null);
  const previousDeleteConfirm = useRef(false);
  const reportsPage = useRef<HTMLDivElement | null>(null);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());

  const toggleDay = (key: string) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useEffect(() => {
    setExpandedDays(new Set());
  }, [periodStart, selectedUser, group, selectedLocationType, selectedProject, workerType]);

  useEffect(() => {
    if (deleteConfirm) deleteCancel.current?.focus();
    else if (previousDeleteConfirm.current && editEntry) deleteTrigger.current?.focus();
    previousDeleteConfirm.current = deleteConfirm;
  }, [deleteConfirm, editEntry]);

  // Query with Eastern instants. The calendar and date labels use local
  // dates made from those Eastern keys, so they never cross a day boundary.
  const periodEnd = getAnchoredPayrollPeriod(periodStart).end;
  const startKey = getPayrollDateKey(periodStart), endKey = getPayrollDateKey(periodEnd);
  const calendarStart = keyDate(startKey), calendarEnd = keyDate(endKey);
  const lunches = useLunches(startKey, endKey,
    true, currentUser.role === "admin" && !!selectedUser);
  const lunchFor = (entry: Entry, day: DayGroup) => {
    if (currentUser.role !== "admin") return null;
    const saved = lunches.data?.find(row => row.workerId === entry.userId && row.date === day.key);
    if (!saved && !lunches.isError) return null;
    const start = saved?.start && easternDateTime(day.key, saved.start);
    // A correction can leave no entry covering a saved lunch. Show the
    // warning once on the first visible row for this worker and payroll day.
    const row = day.entries.find(item => item.userId === entry.userId && (saved?.lunchNeedsReview || !start ||
      (new Date(item.clockInTime) <= start && item.clockOutTime && new Date(item.clockOutTime) > start)));
    if (row !== entry) return null;
    if (saved?.lunchNeedsReview && start) {
      return <span className="block text-label text-warn">Check lunch · {reportTime(start)} · {saved.minutes} min</span>;
    }
    return <span className="block text-label font-normal text-ink-muted">{saved ? lunchSummary(saved) : "Lunch unavailable"}</span>;
  };

  const { data: recorded = [], isLoading: entriesLoading, dataUpdatedAt } = useQuery<TimeEntryWithProject[]>({
    queryKey: ["/api/admin/time-entries", periodStart.toISOString(), "14"],
    enabled: !!selectedUser,
    queryFn: async () => {
      const res = await timeclockFetch(`/api/admin/time-entries?weekStart=${periodStart.toISOString()}&periodDays=14`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
  });

  // Keep the original address for editing. The optional lookup never blocks the timesheet.
  const { data: checks } = useQuery<Record<string, ProjectCheck>>({
    queryKey: ["/api/admin/time-entries", periodStart.toISOString(), "locations", dataUpdatedAt],
    enabled: !!selectedUser && recorded.some(e => e.projectId && !e.isManual && e.latitude != null && e.longitude != null),
    queryFn: async ({ signal }) => {
      const res = await timeclockFetch(`/api/admin/time-entries?weekStart=${periodStart.toISOString()}&periodDays=14&locations=1`, { signal });
      if (!res.ok) throw new Error("Location check unavailable");
      return res.json();
    },
    retry: false,
  });
  const entries = recorded.map(entry => entry.projectId
    ? { ...entry, projectCheck: checks?.[entry.id] ?? { status: "unknown" as const, address: entry.address || entry.project?.address || null } }
    : entry);

  const [locationId, setLocationId] = useState<string | null>(null);
  const locationEntry = entries.find(entry => entry.id === locationId);

  const { data: users = [], isLoading: loadingUsers, isError: rosterError, refetch: retryUsers } = useQuery<ReportUser[]>({
    queryKey: ["/api/time-adjustment/users"],
  });

  const activeWorkers = users.filter(worker => worker.isActive !== false);
  const archivedIds = new Set(users.filter(worker => worker.isActive === false).map(worker => worker.id));
  const selectedArchived = archivedIds.has(selectedUser) || (selectedUser === "group" && group.some(id => archivedIds.has(id)));
  useEffect(() => {
    if (selectedArchived) setSelectedUser("");
  }, [selectedArchived]);

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  function refreshEntries() {
    void queryClient.invalidateQueries({ queryKey: ["/api/admin/time-entries"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/paid-lunch", startKey, endKey, true] });
  }

  const manualEntryMutation = useMutation({
    ...clockAction,
    mutationFn: (data: ManualEntryInput) => apiRequest("POST", "/api/time-entries/manual", data),
    onSuccess: () => {
      refreshEntries();
      toast({ title: "Time entry added successfully" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to add entry", description: error.message, variant: "destructive" });
    },
  });

  const openEditDialog = (entry: TimeEntryWithProject) => {
    if (requestInFlight.current || deleteConfirm) return;
    editTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditError("");
    setDeleteError("");
    setEditEntry(entry);
    const [inDate, inTime] = toLocalDatetimeString(entry.clockInTime).split("T");
    const [outDate = "", outTime = ""] = entry.clockOutTime ? toLocalDatetimeString(entry.clockOutTime).split("T") : [];
    setEditClockInDate(inDate);
    setEditClockInTime(inTime);
    setEditClockOutDate(outDate);
    setEditClockOutTime(outTime);
    setEditBreakMinutes(String(entry.breakMinutes || 0));
    setEditAddress(entry.address || "");
    setEditLocationType(entry.locationType);
    setEditProjectId(entry.projectId || "");
    setEditNotes(entry.notes || "");
  };

  const closeEditDialog = () => {
    if (requestInFlight.current || deleteConfirm) return;
    setEditEntry(null);
    setEditError("");
    setDeleteError("");
  };

  const cancelDelete = () => {
    if (requestInFlight.current) return;
    setDeleteConfirm(false);
    setDeleteError("");
  };

  const editMutation = useMutation({
    ...clockAction,
    mutationFn: async (data: { id: string; reportVersion?: string; clockInTime: Date; clockOutTime: Date | null; breakMinutes: number; address: string; locationType: string; projectId: string | null; notes: string | null }) => {
      return apiRequest("PUT", `/api/admin/time-entries/${data.id}`, {
        reportVersion: data.reportVersion,
        clockInTime: data.clockInTime.toISOString(),
        clockOutTime: data.clockOutTime?.toISOString() ?? null,
        breakMinutes: data.breakMinutes,
        address: data.address || null,
        locationType: data.locationType,
        projectId: data.projectId || null,
        notes: data.notes || null,
      });
    },
    onSuccess: () => {
      refreshEntries();
      requestInFlight.current = null;
      setEditError("");
      setEditEntry(null);
      toast({ title: "Time entry updated" });
    },
    onError: (error: Error) => {
      requestInFlight.current = null;
      setEditError(reportError(error, "Failed to update the time entry."));
    },
  });

  const deleteMutation = useMutation({
    ...clockAction,
    mutationFn: async ({ id, reportVersion }: TimeEntryWithProject) =>
      apiRequest("DELETE", `/api/time-entries/${id}`, reportVersion ? { reportVersion } : undefined),
    onSuccess: () => {
      refreshEntries();
      requestInFlight.current = null;
      setDeleteError("");
      // The edit button belongs to the row being removed; return focus to the report instead.
      editTrigger.current = null;
      setDeleteConfirm(false);
      setEditEntry(null);
      toast({ title: "Time entry deleted" });
    },
    onError: (error: Error) => {
      requestInFlight.current = null;
      setDeleteError(reportError(error, "Failed to delete the time entry."));
    },
  });

  function reportError(error: Error, fallback: string) {
    if (error.message.startsWith("409:")) {
      refreshEntries();
      if (/already has an open shift|More than one shift is open/i.test(error.message)) {
        return "Check the worker’s open shift first.";
      }
      return "Shift changed. Reopen this entry.";
    }
    return error.message || fallback;
  }

  const handleEditSave = () => {
    if (!editEntry || deleteConfirm || requestInFlight.current) return;
    setEditError("");
    const editClockIn = editClockInDate && editClockInTime ? `${editClockInDate}T${editClockInTime}` : "";
    const editClockOut = editClockOutDate && editClockOutTime ? `${editClockOutDate}T${editClockOutTime}` : "";
    const start = editInstant(editClockIn, editEntry.clockInTime);
    const end = editInstant(editClockOut, editEntry.clockOutTime);
    const breakMinutes = Number(editBreakMinutes);
    if (!start || ((editClockOutDate || editClockOutTime) && !end)) {
      setEditError("Enter a valid clock-in time and, if provided, a valid clock-out time.");
      return;
    }
    if (end && end <= start) {
      setEditError("Clock-out time must be after clock-in time.");
      return;
    }
    if (editBreakMinutes.trim() === "" || !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 1440) {
      setEditError("Break must be a whole number of minutes between 0 and 1440.");
      return;
    }
    if (end && breakMinutes > (end.getTime() - start.getTime()) / 60000) {
      setEditError("Break time cannot exceed the entry duration.");
      return;
    }
    if (["on-site", "service-call", "consultation"].includes(editLocationType) && !editProjectId) {
      setEditError("Project is required for this location type.");
      return;
    }
    requestInFlight.current = "save";
    editMutation.mutate({
      id: editEntry.id,
      reportVersion: editEntry.reportVersion,
      clockInTime: start,
      clockOutTime: end,
      breakMinutes,
      address: editAddress,
      locationType: editLocationType,
      projectId: editProjectId || null,
      notes: editNotes || null,
    });
  };

  const handlePreviousPeriod = () => {
    setPeriodStart(getPeriodStart(new Date(periodStart.getTime() - 1)));
  };

  const handleNextPeriod = () => {
    setPeriodStart(getPeriodStart(new Date(periodEnd.getTime() + 1)));
  };

  const handleToday = () => {
    setPeriodStart(getPeriodStart(new Date()));
  };

  const handleDateSelect = (date: Date | undefined) => {
    if (date) {
      // DayPicker returns local midnight. Interpret the chosen date, not
      // that instant, which can still be Saturday in New York.
      setPeriodStart(getPeriodStart(easternDateTime(toLocalDatetimeString(date).slice(0, 10), "12:00")));
      setCalendarOpen(false);
    }
  };

  const isCurrentPeriod = getPeriodStart(new Date()).getTime() === periodStart.getTime();

  const filteredEntries = entries
    .filter(e => workerType === "all" || (isSubcontractor(e.user || users.find(u => u.id === e.userId)) ? "subcontractor" : "employee") === workerType)
    .filter(e => includesWorker(e.userId))
    .filter(e => selectedLocationType === "all" || e.locationType === selectedLocationType)
    .filter(e => selectedProject === "all" || e.projectId === selectedProject)
    .sort((a, b) => new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime());

  const completedEntries = filteredEntries.filter(e => e.clockOutTime);
  // Drive exclusions need the full day sequence. Location/project filters can
  // hide the warehouse or job entry that establishes a commute boundary.
  const driveExclusionContextEntries = entries
    .filter(e => includesWorker(e.userId))
    .filter(e => e.clockOutTime);

  const entryDurations = new Map<string, number>();
  completedEntries.forEach(entry => {
    const raw = calculateDuration(entry.clockInTime, entry.clockOutTime) - (entry.breakMinutes || 0);
    entryDurations.set(entry.id, Math.round(Math.max(0, raw)));
  });

  const totalMinutes = completedEntries.reduce((acc, entry) => {
    return acc + (entryDurations.get(entry.id) || 0);
  }, 0);

  const byType = completedEntries.reduce((acc, entry) => {
    const duration = entryDurations.get(entry.id) || 0;
    acc[entry.locationType] = (acc[entry.locationType] || 0) + duration;
    return acc;
  }, {} as Record<string, number>);

  const activeEntries = completedEntries.filter(e => !archivedIds.has(e.userId) && e.user?.isActive !== false);
  const byUser = activeEntries.reduce((acc, entry) => {
    const duration = entryDurations.get(entry.id) || 0;
    if (!acc[entry.userId]) {
      acc[entry.userId] = { user: entry.user, minutes: 0 };
    }
    acc[entry.userId].minutes += duration;
    return acc;
  }, {} as Record<string, { user?: User; minutes: number }>);

  const userAllowance = (userId: string) => {
    const u = users.find(x => x.id === userId);
    return u?.driveTimeAllowance ?? 45;
  };
  const driveExclusionMap = computeDriveExclusions(
    driveExclusionContextEntries,
    userAllowance,
  );

  const totalBillableDriveMinutes = completedEntries.reduce((acc, entry) => {
    if (entry.locationType === "drive") {
      const duration = entryDurations.get(entry.id) || 0;
      const excluded = driveExclusionMap.get(entry.id) || 0;
      acc += Math.max(0, duration - excluded);
    }
    return acc;
  }, 0);

  const nonDriveMinutes = (byType.warehouse || 0) + (byType.remote || 0) + (byType["on-site"] || 0) + (byType["service-call"] || 0) + (byType.consultation || 0);
  const billableMinutes = nonDriveMinutes + totalBillableDriveMinutes;

  const byProject = completedEntries.reduce((acc, entry) => {
    if (entry.project) {
      const duration = entryDurations.get(entry.id) || 0;
      if (!acc[entry.project.id]) {
        acc[entry.project.id] = { project: entry.project, minutes: 0 };
      }
      acc[entry.project.id].minutes += duration;
    }
    return acc;
  }, {} as Record<string, { project: typeof completedEntries[0]["project"]; minutes: number }>);

  const WEEKLY_THRESHOLD_MINUTES = 40 * 60;

  // ProTech OS (Ben, D-11/D-12): the one overtime rule, the same as paychecks: per worker, each Sunday–Saturday
  // week in Eastern time, minutes after the drive-time rule, in clock-in order; over 40 hours is overtime.
  // Computed on each worker's whole period (the drive and 40-hour context), then shown for the filtered entries.
  // (The app used Monday weeks in browser time and split entries that crossed a week.)
  const overtimeBreakdown = computeOvertimeBreakdown(driveExclusionContextEntries, userAllowance);

  const overtimeByUser = (() => {
    const result: Record<string, { regularMinutes: number; overtimeMinutes: number; weeklyBreakdown: Array<{ weekStart: string; totalMinutes: number; overtimeMinutes: number }> }> = {};
    completedEntries.forEach(entry => {
      const b = overtimeBreakdown.get(entry.id);
      if (!b) return;
      if (!result[entry.userId]) result[entry.userId] = { regularMinutes: 0, overtimeMinutes: 0, weeklyBreakdown: [] };
      const userData = result[entry.userId];
      userData.regularMinutes += b.regularMinutes;
      userData.overtimeMinutes += b.overtimeMinutes;
      let week = userData.weeklyBreakdown.find(w => w.weekStart === b.weekStart);
      if (!week) userData.weeklyBreakdown.push(week = { weekStart: b.weekStart, totalMinutes: 0, overtimeMinutes: 0 });
      week.totalMinutes += b.workedMinutes;
      week.overtimeMinutes += b.overtimeMinutes;
    });
    for (const userId of Object.keys(result)) {
      result[userId].weeklyBreakdown.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    }
    return result;
  })();

  const totalOvertimeMinutes = Object.values(overtimeByUser).reduce((sum, u) => sum + u.overtimeMinutes, 0);
  const totalRegularMinutes = billableMinutes - totalOvertimeMinutes;

  const handleExportCSV = () => {
    const headers = ["Worker", "Worker Type", "Date", "Clock In", "Clock Out", "Hours", "Location Type", "Project/Job", "Address", "Notes"];
    const rows = completedEntries.map(entry => {
      const duration = entryDurations.get(entry.id) || 0;
      return [
        workerLabel(entry.user || users.find(u => u.id === entry.userId)),
        isSubcontractor(entry.user || users.find(u => u.id === entry.userId)) ? "Subcontractor" : "Employee",
        reportDate(entry.clockInTime),
        reportTime(entry.clockInTime),
        entry.clockOutTime ? reportTime(entry.clockOutTime) : "",
        formatHours(duration),
        entry.locationType,
        entry.project?.name || "",
        entry.projectCheck?.address || entry.address || "",
        entry.notes || "",
      ];
    });

    const summaryRows = [
      [],
      ["OVERTIME SUMMARY"],
      ["Technician", "Total Hours", "Regular Hours", "Overtime Hours (1.5x)"],
      ...Object.entries(overtimeByUser).map(([userId, { regularMinutes, overtimeMinutes }]) => {
        const user = users.find(u => u.id === userId);
        return [
          workerLabel(user),
          formatHours(regularMinutes + overtimeMinutes),
          formatHours(regularMinutes),
          overtimeMinutes > 0 ? formatHours(overtimeMinutes) : "0",
        ];
      }),
    ];

    const csv = [
      headers.join(","),
      ...rows.map(row => row.map(csvCell).join(",")),
      ...summaryRows.map(row => row.map(csvCell).join(",")),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `time-report-${formatDate(calendarStart)}.csv`;
    a.click();
  };

  const totalDriveMinutes = byType.drive || 0;
  const driveExcluded = totalDriveMinutes - totalBillableDriveMinutes;

  const weeklyData = (() => {
    const weeks: Record<string, {
      weekStart: Date;
      weekEnd: Date;
      entries: typeof filteredEntries;
      totalMinutes: number;
      billableMinutes: number;
      overtimeMinutes: number;
      driveMinutes: number;
      driveExcluded: number;
      byType: Record<string, number>;
    }> = {};

    filteredEntries.forEach(entry => {
      const key = weekKeyOf(entry.clockInTime);
      if (!weeks[key]) {
        const ws = keyDate(key);
        const we = new Date(ws);
        we.setDate(we.getDate() + 6);
        weeks[key] = { weekStart: ws, weekEnd: we, entries: [], totalMinutes: 0, billableMinutes: 0, overtimeMinutes: 0, driveMinutes: 0, driveExcluded: 0, byType: {} };
      }
      weeks[key].entries.push(entry);

      if (entry.clockOutTime) {
        const dur = entryDurations.get(entry.id) || 0;
        weeks[key].totalMinutes += dur;
        weeks[key].byType[entry.locationType] = (weeks[key].byType[entry.locationType] || 0) + dur;

        if (entry.locationType === "drive") {
          weeks[key].driveMinutes += dur;
          const excluded = driveExclusionMap.get(entry.id) || 0;
          weeks[key].driveExcluded += excluded;
        }
      }
    });

    for (const key of Object.keys(weeks)) {
      const w = weeks[key];
      const nonDrive = Object.entries(w.byType)
        .filter(([t]) => t !== "drive")
        .reduce((s, [, m]) => s + m, 0);
      const driveBillable = w.driveMinutes - w.driveExcluded;
      w.billableMinutes = nonDrive + driveBillable;
    }

    for (const [, userData] of Object.entries(overtimeByUser)) {
      for (const wb of userData.weeklyBreakdown) {
        if (weeks[wb.weekStart]) {
          weeks[wb.weekStart].overtimeMinutes += wb.overtimeMinutes;
        }
      }
    }

    return Object.values(weeks).sort((a, b) => a.weekStart.getTime() - b.weekStart.getTime());
  })();

  const stats = [
    { label: "Total Hours", value: formatHours(totalMinutes), subtitle: totalOvertimeMinutes > 0 ? `${formatHours(totalRegularMinutes)} regular` : undefined, icon: Clock, className: "text-primary" },
    {
      label: "Overtime",
      value: formatHours(totalOvertimeMinutes),
      subtitle: totalOvertimeMinutes > 0 ? "over 40 hrs/week (1.5x)" : "none this period",
      icon: Clock,
      className: totalOvertimeMinutes > 0 ? "text-orange-600 dark:text-orange-500" : "text-muted-foreground"
    },
    {
      label: "Regular Hours",
      value: formatHours(totalRegularMinutes),
      subtitle: driveExcluded > 0 ? `${formatHours(driveExcluded)} drive excluded` : undefined,
      icon: DollarSign,
      className: "text-green-600 dark:text-green-500"
    },
    { label: "Warehouse", value: formatHours(byType.warehouse || 0), icon: Building2, className: "text-muted-foreground" },
    { label: "Remote", value: formatHours(byType.remote || 0), icon: Laptop, className: "text-chart-2" },
    { label: "On-Site", value: formatHours(byType["on-site"] || 0), icon: HardHat, className: "text-chart-4" },
    { label: "Service Call", value: formatHours(byType["service-call"] || 0), icon: Wrench, className: "text-chart-5" },
    { label: "Drive Time", value: formatHours(totalDriveMinutes), subtitle: totalBillableDriveMinutes > 0 ? `${formatHours(totalBillableDriveMinutes)} billable (over allowance)` : totalDriveMinutes > 0 ? "within allowance" : undefined, icon: Car, className: "text-chart-3" },
  ];

  if (!selectedUser || selectedArchived) {
    if (rosterError) return <Button className="m-4" onClick={() => retryUsers()}>Retry loading workers</Button>;
    if (loadingUsers) return <p role="status" className="p-5 text-muted-foreground">Loading workers…</p>;
    return <ReportWorkerPicker userId={currentUser.id} workers={activeWorkers} onChoose={id => {
      setWorkerType("all"); setSelectedUser(id);
    }} />;
  }

  return (
    <div ref={reportsPage} tabIndex={-1} className="w-full min-w-0 px-4 pt-3 md:p-6 space-y-3 md:space-y-4" data-testid="reports-page">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <PageHeader title="Reports" />
            {currentUser.role === "admin" ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <FieldDayReview />
                <Button asChild variant="link" size="inline">
                  <Link href="/admin/paychecks" aria-label="Review payroll in Paychecks">Paychecks</Link>
                </Button>
              </div>
            ) : <p className="text-muted-foreground text-xs md:text-sm mt-0.5">View and export time reports</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {currentUser.role === "admin" && <InvoiceHours workers={activeWorkers} selected={selectedUser} projects={projects}
              onSaved={(worker, date, count) => {
                setPeriodStart(getPeriodStart(new Date(date+"T12:00:00Z")));
                setSelectedUser(worker); setWorkerType("all"); setSelectedLocationType("all"); setSelectedProject("all");
                setExpandedDays(new Set());
                refreshEntries();
                toast({ title: `Added ${count} invoice ${count === 1 ? "entry" : "entries"}`, description: "Showing the period containing the first line." });
              }} />}
            {currentUser.role === "admin" && <ManualEntryDialog
              userRole={currentUser.role}
              projects={projects}
              users={activeWorkers}
              onSubmit={(data) => manualEntryMutation.mutate(data)}
              isLoading={manualEntryMutation.isPending}
              triggerButton={
                <Button variant="secondary" size="sm" className="gap-1.5" data-testid="button-admin-add-entry">
                  <Plus />
                  <span className="hidden sm:inline">Add</span> Entry
                </Button>
              }
            />}
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={handleExportCSV}
              disabled={completedEntries.length === 0}
              data-testid="button-export-csv"
            >
              <Download />
              <span className="hidden sm:inline">Export</span> CSV
            </Button>
          </div>
        </div>

        <div className="flex min-w-0 flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1 sm:gap-2">
            <Button
              variant="ghost"
              size="icon"
              tone="brand"
              aria-label="Previous period"
              onClick={handlePreviousPeriod}
              data-testid="button-prev-period"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>

            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  inset="compact" className="w-full min-w-0 justify-center gap-1.5 tabular-nums"
                  aria-label={'From ' + formatDate(calendarStart) + ' through ' + formatDate(calendarEnd)}
                  data-testid="button-date-picker"
                >
                  <CalendarIcon />
                  <span className="min-w-0 whitespace-normal font-medium">
                    {formatDate(calendarStart)} — {formatDate(calendarEnd)}
                  </span>
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="center">
                <Calendar
                  mode="single"
                  selected={calendarStart}
                  defaultMonth={calendarStart}
                  today={keyDate(getPayrollDateKey(new Date()))}
                  modifiers={{ period: { from: calendarStart, to: calendarEnd } }}
                  modifiersClassNames={{ period: 'bg-brand-soft text-brand-ink' }}
                  onSelect={handleDateSelect}
                  initialFocus
                />
                {!isCurrentPeriod && (
                  <div className="p-2 border-t">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        handleToday();
                        setCalendarOpen(false);
                      }}
                      className="w-full"
                      data-testid="button-go-to-today"
                    >
                      Go to Current Period
                    </Button>
                  </div>
                )}
              </PopoverContent>
            </Popover>

            <Button
              variant="ghost"
              size="icon"
              tone="brand"
              aria-label="Next period"
              onClick={handleNextPeriod}
              data-testid="button-next-period"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Select value={selectedUser} onValueChange={value => {
              if (value === "choose-group") setDraftGroup(selectedUser === "group" ? group : selectedUser === "all" ? [] : [selectedUser]);
              else if (value) setSelectedUser(value);
            }}>
              <SelectTrigger className="w-full sm:w-[160px]" aria-label="Workers" data-testid="select-user-filter">
                <SelectValue placeholder="All workers" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Workers</SelectItem>
                <SelectItem value="choose-group">Choose multiple…</SelectItem>
                {selectedUser === "group" && <SelectItem value="group">{group.length} workers</SelectItem>}
                {activeWorkers.filter(user => workerType === "all" || (isSubcontractor(user) ? "subcontractor" : "employee") === workerType).map(user => (
                  <SelectItem key={user.id} value={user.id}>
                    {workerLabel(user)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={workerType} onValueChange={value => { setWorkerType(value); setSelectedUser("all"); }}>
              <SelectTrigger className="w-full sm:w-[180px]" aria-label="Worker type" data-testid="select-report-worker-type"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All worker types</SelectItem><SelectItem value="employee">Employees</SelectItem><SelectItem value="subcontractor">Subcontractors</SelectItem></SelectContent>
            </Select>
            <Select value={selectedLocationType} onValueChange={setSelectedLocationType}>
              <SelectTrigger className="w-full sm:w-[150px]" aria-label="Location type" data-testid="select-location-filter">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="warehouse">Warehouse</SelectItem>
                <SelectItem value="remote">Remote</SelectItem>
                <SelectItem value="on-site">On-Site</SelectItem>
                <SelectItem value="service-call">Service Call</SelectItem>
                <SelectItem value="consultation">Consultation</SelectItem>
                <SelectItem value="drive">Drive Time</SelectItem>
              </SelectContent>
            </Select>

            <ProjectSelector
              projects={projects}
              value={selectedProject === "all" ? undefined : selectedProject}
              onValueChange={(projectId) => setSelectedProject(projectId || "all")}
              allowClear
              clearLabel="All Projects"
              compact
              includeInactive
              placeholder="All Projects"
              testIdPrefix="select-project-filter"
              triggerTestId="select-project-filter"
              className="w-full sm:w-[190px]"
            />

            {(workerType !== "all" || selectedLocationType !== "all" || selectedProject !== "all") && (
              <Button
                variant="ghost"
                size="sm"
                className="gap-1.5 shrink-0"
                onClick={() => {
                  setWorkerType("all");
                  setSelectedLocationType("all");
                  setSelectedProject("all");
                }}
                data-testid="button-clear-filters"
              >
                <X className="h-4 w-4" />
                Clear
              </Button>
            )}
          </div>
        </div>
      </div>

      {entriesLoading ? (
        <Skeleton className="h-24" />
      ) : (
        // D-48 clean-up: one slim panel of numbers (four to a row on phones) instead of eight boxed tiles.
        <>
        <div className="grid grid-cols-2 lg:grid-cols-8 overflow-hidden rounded-xl border border-line bg-surface" data-testid="report-summary">
          {stats.filter((stat, i) => showEmpty || i < 2 || stat.value !== formatHours(0)).map((stat, index) => {
            const Icon = stat.icon;
            return (
              <div
                key={stat.label}
                className={`min-w-0 px-3 py-1.5 md:px-4 md:py-3 ${index % 2 === 1 ? "border-l border-line" : ""} ${index >= 2 ? "border-t border-line" : ""} lg:border-t-0 ${index > 0 ? "lg:border-l" : ""}`}
                data-testid={`card-report-stat-${stat.label.toLowerCase().replace(/\s/g, '-')}`}
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1">
                    <Icon className={`h-3 w-3 shrink-0 ${stat.className}`} />
                    <span className="truncate text-[12px] font-medium leading-4 text-muted-foreground">
                      {stat.label}
                    </span>
                  </div>
                  <div className="text-[15px] font-semibold leading-5 tabular-nums md:text-xl">
                    {stat.value}
                  </div>
                </div>
                {stat.subtitle && (
                  <div className="text-[11px] leading-tight md:text-xs text-muted-foreground">
                    {stat.subtitle}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm">
          <span className="text-ink-muted">{[selectedUser === 'all' ? 'All workers' : activeWorkers.filter(u => includesWorker(u.id)).map(workerLabel).join(', '), workerType !== 'all' && workerType, selectedLocationType !== 'all' && selectedLocationType, selectedProject !== 'all' && 'Project filtered'].filter(Boolean).join(' · ')}</span>
          {stats.slice(2).some(stat => stat.value === formatHours(0)) && <Button type="button" variant="link" size="inline" aria-expanded={showEmpty} onClick={() => setShowEmpty(v => !v)}>{showEmpty ? 'Hide empty categories' : 'Show all categories'}</Button>}
        </div>
        </>
      )}

      <div className="grid min-w-0 grid-cols-1 lg:grid-cols-3 gap-4 md:gap-6">
        <div className="min-w-0 lg:col-span-2">
          {entriesLoading ? (
            <Skeleton className="h-96" />
          ) : filteredEntries.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-8 md:py-12">
                <FileBarChart className="h-8 w-8 text-muted-foreground/50 mb-3" />
                <h3 className="text-base md:text-lg font-medium mb-1">No entries found</h3>
                <p className="text-muted-foreground text-xs md:text-sm text-center">
                  No time entries for this period
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3 md:space-y-6">
              {weeklyData.map((week, weekIdx) => {
                const weekLabel = `${week.weekStart.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} — ${week.weekEnd.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
                const weekBillableDrive = week.driveMinutes - week.driveExcluded;
                return (
                  <div key={weekIdx} data-testid={`section-week-${weekIdx}`}>
                    <div className="mb-2 md:mb-3">
                      <h3 className="mb-1.5 px-1 text-[13px] font-semibold leading-[18px] md:text-base md:mb-2">Week {weekIdx + 1}: {weekLabel} · ET</h3>
                      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-line bg-surface sm:grid-cols-4 [&>div]:min-w-0 [&>div]:flex [&>div]:flex-wrap [&>div]:items-baseline [&>div]:justify-between [&>div]:gap-x-2 [&>div>div:nth-child(n+3)]:w-full sm:[&>div]:block [&>div:nth-child(even)]:border-l [&>div:nth-child(n+3)]:border-t [&>div]:border-line sm:[&>div:nth-child(n+2)]:border-l sm:[&>div:nth-child(n+3)]:border-t-0" data-testid={`week-summary-${weekIdx}`}>
                        <div className="px-3 py-1.5 md:p-2.5">
                          <div className="text-[11px] leading-4 font-medium text-muted-foreground">Total</div>
                          <div className="text-[14px] leading-5 md:text-base font-semibold tabular-nums">{formatHours(week.totalMinutes)}</div>
                        </div>
                        <div className="px-3 py-1.5 md:p-2.5">
                          <div className="text-[11px] leading-4 font-medium text-muted-foreground">Regular</div>
                          <div className="text-[14px] leading-5 md:text-base font-semibold tabular-nums text-ok">{formatHours(week.billableMinutes - week.overtimeMinutes)}</div>
                          {week.driveExcluded > 0 && (
                            <div className="text-[9px] text-muted-foreground">{formatHours(week.driveExcluded)} drive excluded</div>
                          )}
                        </div>
                        <div className="px-3 py-1.5 md:p-2.5">
                          <div className="text-[11px] leading-4 font-medium text-muted-foreground">Overtime</div>
                          <div className={`text-[14px] leading-5 md:text-base font-semibold tabular-nums ${week.overtimeMinutes > 0 ? 'text-warn' : 'text-muted-foreground'}`}>
                            {week.overtimeMinutes > 0 ? formatHours(week.overtimeMinutes) : '0 min'}
                          </div>
                          {week.overtimeMinutes > 0 && (
                            <div className="text-[9px] text-muted-foreground">over 40hrs (1.5x)</div>
                          )}
                        </div>
                        <div className="px-3 py-1.5 md:p-2.5">
                          <div className="text-[11px] leading-4 font-medium text-muted-foreground">Drive</div>
                          <div className="text-[14px] leading-5 md:text-base font-semibold tabular-nums">{formatHours(week.driveMinutes)}</div>
                          {weekBillableDrive > 0 && (
                            <div className="text-[9px] text-muted-foreground">{formatHours(weekBillableDrive)} billable</div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Day-grouped entries */}
                    <div className="space-y-2">
                      {groupEntriesByDay(week.entries, entryDurations).map((day) => {
                        const dayCollapsed = !expandedDays.has(day.key);
                        const dayLabel = day.date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
                        return (
                          <div key={day.key} className="rounded-lg border border-line bg-surface overflow-hidden" data-testid={`section-day-${day.key}`}>
                            <Button surface="row"
                              type="button"
                              aria-expanded={!dayCollapsed}
                              onClick={() => toggleDay(day.key)}
                              className="min-h-9 justify-between gap-3 px-3 py-1.5 bg-surface-sunk/60 hover:bg-surface-sunk"
                              data-testid={`button-toggle-day-${day.key}`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", dayCollapsed && "-rotate-90")} />
                                <span className="font-semibold text-[13px] truncate">{dayLabel}</span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 text-xs">
                                <span className="text-muted-foreground hidden sm:inline">
                                  {day.entries.length} {day.entries.length === 1 ? 'entry' : 'entries'}
                                </span>
                                {day.activeCount > 0 && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-chart-3/15 text-chart-3 font-medium">
                                    {day.activeCount} active
                                  </span>
                                )}
                                <span className="font-bold tabular-nums text-sm">{formatHours(day.totalMinutes)}</span>
                              </div>
                            </Button>

                            {!dayCollapsed && (
                              <>
                                {/* Mobile Card View */}
                                <div className="md:hidden divide-y divide-line border-t border-line">
                                  {day.entries.map((entry) => (
                                    <div key={entry.id} className="px-3 py-2" data-testid={`card-report-entry-${entry.id}`}>
                                      <Button surface="row" type="button" className="items-start justify-between rounded"
                                        onClick={() => openEditDialog(entry)} title="Edit time entry" aria-haspopup="dialog"
                                        data-testid={`button-edit-entry-mobile-${entry.id}`}>
                                        <span className="min-w-0">
                                          <span className="block font-medium text-[14px] leading-5 [overflow-wrap:anywhere]">
                                            {workerLabel(entry.user || users.find(u => u.id === entry.userId))}
                                            {lunchFor(entry, day)}
                                            {invoiceLabel(entry) && <span className="block text-xs text-muted-foreground">{invoiceLabel(entry)}</span>}
                                          </span>
                                          <span className="block text-xs text-muted-foreground tabular-nums">
                                            {reportTime(entry.clockInTime)} – {entry.clockOutTime ? reportTime(entry.clockOutTime) : "now"}
                                          </span>
                                        </span>
                                        <span className="font-bold text-sm tabular-nums shrink-0">
                                          {entry.clockOutTime ? formatDuration(entryDurations.get(entry.id) || 0) : "Active"}
                                        </span>
                                      </Button>
                                      <div className="mt-1 flex min-w-0 items-center justify-between gap-2">
                                        <LocationBadge type={entry.locationType} projectName={entry.project?.name} size="sm"
                                          className="min-w-0 flex-wrap whitespace-normal [&>span]:min-w-0 [&>span]:[overflow-wrap:anywhere]" />
                                        <ReportAddress entry={entry} mobile onOpen={setLocationId} />
                                      </div>
                                    </div>
                                  ))}
                                </div>

                                {/* Desktop Table View */}
                                <div className="hidden md:block border-t">
                                  {/* Each day has its own table. Reserve the same space for times and actions,
                                      then share the remaining width among technician, location and address. */}
                                  <Table className="min-w-[36rem] table-fixed [&_th]:px-1.5 [&_td]:px-1.5">
                                    <colgroup>
                                      <col />
                                      <col />
                                      <col className="w-20" />
                                      <col className="w-20" />
                                      <col className="w-[5.5rem]" />
                                      <col />
                                    </colgroup>
                                    <TableHeader>
                                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                                        <TableHead className="font-semibold">Technician</TableHead>
                                        <TableHead className="font-semibold">Location</TableHead>
                                        <TableHead className="font-semibold">Clock In</TableHead>
                                        <TableHead className="font-semibold">Clock Out</TableHead>
                                        <TableHead className="font-semibold text-right">Hours</TableHead>
                                        <TableHead className="font-semibold">Address</TableHead>
                                      </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                      {day.entries.map((entry) => (
                                        <TableRow key={entry.id} data-testid={`row-report-entry-${entry.id}`}>
                                          <TableCell className="font-medium [overflow-wrap:anywhere]">
                                            <Button surface="cell" type="button" title="Edit time entry" aria-haspopup="dialog" className="text-left hover:underline focus-visible:ring-2"
                                              onClick={() => openEditDialog(entry)} data-testid={`button-edit-entry-${entry.id}`}>
                                              {workerLabel(entry.user || users.find(u => u.id === entry.userId))}
                                            {lunchFor(entry, day)}
                                            {invoiceLabel(entry) && <span className="block text-xs text-muted-foreground">{invoiceLabel(entry)}</span>}
                                            </Button>
                                          </TableCell>
                                          <TableCell>
                                            <LocationBadge
                                              type={entry.locationType}
                                              projectName={entry.project?.name}
                                              size="sm"
                                              className="max-w-full flex-wrap whitespace-normal [&>span]:min-w-0 [&>span]:[overflow-wrap:anywhere]"
                                            />
                                          </TableCell>
                                          <TableCell className="whitespace-nowrap tabular-nums">{reportTime(entry.clockInTime)}</TableCell>
                                          <TableCell className="whitespace-nowrap tabular-nums">
                                            {entry.clockOutTime ? reportTime(entry.clockOutTime) : "—"}
                                          </TableCell>
                                          <TableCell className="text-right tabular-nums font-medium">
                                            {entry.clockOutTime
                                              ? formatDuration(entryDurations.get(entry.id) || 0)
                                              : "—"
                                            }
                                          </TableCell>
                                          <TableCell>
                                            <ReportAddress entry={entry} onOpen={setLocationId} />
                                          </TableCell>
                                        </TableRow>
                                      ))}
                                    </TableBody>
                                  </Table>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid min-w-0 grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
          <Card>
            <CardHeader className="pb-2 md:pb-3 p-3 md:p-6">
              <CardTitle className="text-sm md:text-base flex items-center gap-2">
                <Users className="h-4 w-4" />
                Hours by Technician
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
              {Object.values(byUser).length === 0 ? (
                <p className="text-xs md:text-sm text-muted-foreground text-center py-3">No data</p>
              ) : (
                <div className="space-y-2 md:space-y-3">
                  {Object.values(byUser)
                    .sort((a, b) => b.minutes - a.minutes)
                    .map(({ user, minutes }) => {
                      const userOT = user?.id ? overtimeByUser[user.id] : null;
                      return (
                        <div key={user?.id}>
                          <div className="flex items-center justify-between text-xs md:text-sm gap-2">
                            <span className="truncate">{workerLabel(user)}</span>
                            <div className="text-right shrink-0">
                              <span className="font-medium tabular-nums">{formatHours(minutes)}</span>
                              {userOT && userOT.overtimeMinutes > 0 && (
                                <div className="text-[10px] text-orange-600 dark:text-orange-400 tabular-nums">
                                  +{formatHours(userOT.overtimeMinutes)} OT
                                </div>
                              )}
                            </div>
                          </div>
                          {userOT && userOT.overtimeMinutes > 0 && userOT.weeklyBreakdown.length > 0 && (
                            <div className="mt-1 ml-2 space-y-0.5">
                              {userOT.weeklyBreakdown.map(week => {
                                const weekDate = keyDate(week.weekStart);
                                const weekEnd = new Date(weekDate);
                                weekEnd.setDate(weekEnd.getDate() + 6);
                                const label = `${weekDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${weekEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
                                return (
                                  <div key={week.weekStart} className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
                                    <span>{label}</span>
                                    <span>
                                      {formatHours(week.totalMinutes)} billable
                                      {week.overtimeMinutes > 0 && (
                                        <span className="text-orange-600 dark:text-orange-400 ml-1">
                                          ({formatHours(week.overtimeMinutes)} OT)
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2 md:pb-3 p-3 md:p-6">
              <CardTitle className="text-sm md:text-base">Hours by Project</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
              {Object.values(byProject).length === 0 ? (
                <p className="text-xs md:text-sm text-muted-foreground text-center py-3">No project data</p>
              ) : (
                <div className="space-y-2 md:space-y-3">
                  {Object.values(byProject)
                    .sort((a, b) => b.minutes - a.minutes)
                    .slice(0, 8)
                    .map(({ project, minutes }) => (
                      <div key={project?.id} className="flex items-center justify-between text-xs md:text-sm gap-2">
                        <div className="truncate flex-1 min-w-0">
                          <div className="font-medium truncate">{project?.name}</div>
                          {project?.clientName && (
                            <div className="text-[10px] md:text-xs text-muted-foreground truncate">
                              {project.clientName}
                            </div>
                          )}
                        </div>
                        <span className="font-medium tabular-nums shrink-0">
                          {formatHours(minutes)}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </CardContent>
          </Card>

          <TechnicianLocationsCard entries={activeEntries} users={activeWorkers} />
        </div>
      </div>

      <Dialog open={draftGroup !== null} onOpenChange={open => { if (!open) setDraftGroup(null); }}>
        <DialogContent className="max-w-sm max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto]">
          <DialogHeader><DialogTitle>Choose workers</DialogTitle><DialogDescription>Compare time in the same report.</DialogDescription></DialogHeader>
          <div className="overflow-y-auto divide-y divide-line">
            {activeWorkers.map(w => <label className="flex items-center min-h-11 gap-3" key={w.id}>
              <Checkbox checked={draftGroup?.includes(w.id) ?? false}
                onChange={e => setDraftGroup(e.target.checked ? [...(draftGroup ?? []), w.id] : (draftGroup ?? []).filter(id => id !== w.id))}/>
              {workerLabel(w)}
            </label>)}
          </div>
          <Button disabled={!draftGroup?.length} onClick={() => {
            if (!draftGroup?.length) return;
            setGroup(draftGroup); setWorkerType("all"); setSelectedUser(draftGroup.length === 1 ? draftGroup[0] : "group"); setDraftGroup(null);
          }}>Show selected workers</Button>
        </DialogContent>
      </Dialog>

      <Dialog open={!!locationEntry} onOpenChange={open => { if (!open) setLocationId(null); }}>
        {locationEntry && <ClockInDetails entry={locationEntry} entries={entries} />}
      </Dialog>

      <Dialog open={!!editEntry} onOpenChange={(open) => { if (!open) closeEditDialog(); }}>
        <DialogContent
          role={deleteConfirm ? "alertdialog" : "dialog"}
          className={cn(
            "w-[calc(100vw-2rem)] max-w-md min-w-0 grid-cols-[minmax(0,1fr)] max-h-[calc(100dvh-2rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg p-4 sm:w-full sm:max-h-[92dvh] sm:p-6",
            deleteConfirm && "[&>button:last-child]:hidden"
          )}
          onInteractOutside={(event) => {
            if (deleteConfirm || requestInFlight.current) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (deleteConfirm || requestInFlight.current) {
              event.preventDefault();
              if (deleteConfirm) cancelDelete();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (editTrigger.current?.isConnected) editTrigger.current.focus();
            else reportsPage.current?.focus();
            editTrigger.current = null;
          }}
        >
          {deleteConfirm ? (
            <>
              <DialogHeader>
                <DialogTitle>Delete this time entry?</DialogTitle>
                <DialogDescription className="min-w-0 [overflow-wrap:anywhere]">
                  This permanently removes the entry
                  {editEntry ? ` for ${workerLabel(editEntry.user || users.find(u => u.id === editEntry.userId))}` : ""}. This action cannot be undone.
                </DialogDescription>
              </DialogHeader>
              {deleteError && <p role="alert" className="min-w-0 text-sm text-destructive [overflow-wrap:anywhere]" data-testid="delete-entry-error">{deleteError}</p>}
              <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
                <Button ref={deleteCancel} variant="outline" onClick={cancelDelete} disabled={deleteMutation.isPending} className="w-full sm:w-auto mt-0" data-testid="button-delete-cancel">Cancel</Button>
                <Button
                  onClick={() => {
                    if (!editEntry || requestInFlight.current) return;
                    requestInFlight.current = "delete";
                    setDeleteError("");
                    deleteMutation.mutate(editEntry);
                  }}
                  disabled={deleteMutation.isPending || editMutation.isPending}
                  className="w-full sm:w-auto bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  data-testid="button-delete-confirm"
                >
                  {deleteMutation.isPending ? "Deleting..." : "Delete"}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
          <DialogHeader>
            <DialogTitle>Edit Time Entry</DialogTitle>
            <DialogDescription>Saved edits are sent to the Timeclock managers' notifications.</DialogDescription>
          </DialogHeader>
          {editEntry && (
            <div className="min-w-0 space-y-4">
              <div className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                <span>{workerLabel(editEntry.user || users.find(u => u.id === editEntry.userId))}</span>
                {editingOutsideEastern && " · Editing in local time"}
              </div>
              {/* D-51: Clock In and Clock Out are two rows, each a date and a time side by side, so the native date and
                  time fields fit a 393px phone (two columns of two pickers ran off the right edge on iPhone). */}
              <div className="tc-datetime-fields min-w-0 space-y-3">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="edit-clock-in-date">Clock In</Label>
                  <div className="grid min-w-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-2">
                    <Input id="edit-clock-in-date" type="date" aria-label="Clock In date"
                      value={editClockInDate} onChange={(e) => setEditClockInDate(e.target.value)}
                      className="w-full min-w-0 text-base md:text-sm" data-testid="input-edit-clock-in-date" />
                    <Input type="time" aria-label="Clock In time"
                      value={editClockInTime} onChange={(e) => setEditClockInTime(e.target.value)}
                      className="w-full min-w-0 text-base md:text-sm" data-testid="input-edit-clock-in-time" />
                  </div>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="edit-clock-out-date" title="Clock out is optional">Clock Out <span className="font-normal text-ink-muted">(optional)</span></Label>
                  <div className="grid min-w-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-2">
                    <Input id="edit-clock-out-date" type="date" aria-label="Clock Out date"
                      value={editClockOutDate} onChange={(e) => {
                        setEditClockOutDate(e.target.value);
                        if (!e.target.value) setEditClockOutTime("");
                      }}
                      className="w-full min-w-0 text-base md:text-sm" data-testid="input-edit-clock-out-date" />
                    <Input type="time" aria-label="Clock Out time"
                      value={editClockOutTime} onChange={(e) => setEditClockOutTime(e.target.value)}
                      className="w-full min-w-0 text-base md:text-sm" data-testid="input-edit-clock-out-time" />
                  </div>
                </div>
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="edit-location-type">Location Type</Label>
                <Select value={editLocationType} onValueChange={(type) => {
                  if (type !== editLocationType && !["on-site", "service-call", "consultation"].includes(type)) {
                    setEditProjectId("");
                    setEditAddress("");
                  }
                  setEditLocationType(type);
                }}>
                  <SelectTrigger id="edit-location-type" className="w-full min-w-0" data-testid="select-edit-location">
                    <SelectValue placeholder="Select location type" />
                  </SelectTrigger>
                  <SelectContent className="z-[400]">
                    <SelectItem value="warehouse">Warehouse</SelectItem>
                    <SelectItem value="remote">Remote</SelectItem>
                    <SelectItem value="on-site">On-Site</SelectItem>
                    <SelectItem value="service-call">Service Call</SelectItem>
                    <SelectItem value="consultation">Consultation</SelectItem>
                    <SelectItem value="drive">Drive Time</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Project/Job {(editLocationType === "on-site" || editLocationType === "service-call" || editLocationType === "consultation") && <span className="text-destructive">*</span>}</Label>
                <ProjectSelector
                  projects={projects}
                  value={editProjectId || undefined}
                  selectedProject={editEntry.projectId === editProjectId ? editEntry.project : undefined}
                  onValueChange={(projectId, project) => {
                    if (projectId !== editProjectId) setEditAddress(project?.address || "");
                    setEditProjectId(projectId);
                  }}
                  allowClear
                  clearLabel="No project"
                  resetKey={`${editEntry.id}-${editLocationType}`}
                  className="min-w-0 [&_[data-testid=button-edit-project-selected]>div]:min-w-0 [&_[data-testid=button-edit-project-selected]>div]:max-w-full"
                  testIdPrefix="button-edit-project"
                  searchTestId="input-edit-project-search"
                />
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="edit-break-minutes">Unpaid break (minutes)</Label>
                <Input
                  id="edit-break-minutes"
                  type="number"
                  min={0}
                  value={editBreakMinutes}
                  onChange={(e) => setEditBreakMinutes(e.target.value)}
                  className="min-w-0 text-base md:text-sm"
                  data-testid="input-edit-break-minutes"
                />
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="edit-notes">Notes</Label>
                <Input
                  id="edit-notes"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Add notes..."
                  data-testid="input-edit-notes"
                />
              </div>
            </div>
          )}
          {editError && <p role="alert" className="min-w-0 text-sm text-destructive [overflow-wrap:anywhere]" data-testid="edit-entry-error">{editError}</p>}
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {currentUser.role === "admin" && <Button
              ref={deleteTrigger}
              variant="outline"
              onClick={() => {
                if (requestInFlight.current) return;
                setDeleteError("");
                setDeleteConfirm(true);
              }}
              disabled={editMutation.isPending || deleteMutation.isPending}
              className="w-full sm:w-auto text-destructive hover:text-destructive gap-1.5"
              data-testid="button-edit-delete"
            >
              <Trash2 className="h-4 w-4" />
              Delete
            </Button>}
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              <Button variant="outline" onClick={closeEditDialog} disabled={editMutation.isPending || deleteMutation.isPending || deleteConfirm} className="w-full sm:w-auto" data-testid="button-edit-cancel">
                Cancel
              </Button>
              <Button onClick={handleEditSave} disabled={editMutation.isPending || deleteMutation.isPending || deleteConfirm} className="w-full sm:w-auto" data-testid="button-edit-save">
                {editMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <FloatingNav activeTab="reports" isAdmin={currentUser.role === "admin"} canViewReports={currentUser.role === "project_manager"} />

      <div className="h-28" />
    </div>
  );
}
