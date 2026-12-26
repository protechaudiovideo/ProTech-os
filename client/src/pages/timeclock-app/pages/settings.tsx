import { PageHeader } from '@/components/page-chrome';
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, timeclockFetch } from "@/pages/timeclock-app/lib/queryClient";
import { IconButton } from "@/components/ds/icon-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Bell, BellRing, Calendar, Car, CheckCircle, ChevronDown, Clock, History, Loader2, Plus, ShieldCheck, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { AdminPtoSettings } from "@/pages/timeclock-app/components/admin-pto-settings";
import { ReportWorkerSettings } from "@/pages/timeclock-app/components/report-workers";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import { PaySettingsCard } from "@/pages/timeclock-app/components/pay-settings";
import { useState } from "react";
import { useSearch } from "wouter";
import type { User } from "@shared/schema/timeclock";

interface NotificationPrefs {
  notifyClockEvents: boolean;
  notifyReminders: boolean;
  notifyApprovals: boolean;
  notifyCalendarDigest: boolean;
  notifyDriveAlerts: boolean;
}

interface CalendarStatus {
  connected: boolean;
  email?: string;
  available?: boolean;
  message?: string;
  // ProTech OS: one Google Calendar for the company, connected in Admin → Integrations (D-44)
  canConfigure?: boolean;
  managedIn?: string;
  lastSyncAt?: string | null;
  lastError?: string | null;
}

interface SettingsProps {
  user: User;
}

function generateTimeOptions() {
  const options = [];
  for (let h = 5; h <= 22; h++) {
    for (let m = 0; m < 60; m += 30) {
      const value = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
      const d = new Date(2000, 0, 1, h, m);
      const label = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
      options.push({ value, label });
    }
  }
  return options;
}

const timeOptions = generateTimeOptions();

function ApprovalToggleCard() {
  const { toast } = useToast();
  const { data } = useQuery<{ requireApproval: boolean }>({
    queryKey: ["/api/admin/settings/require-approval"],
  });

  const mutation = useMutation({
    mutationFn: async (requireApproval: boolean) => {
      const res = await apiRequest("PUT", "/api/admin/settings/require-approval", { requireApproval });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: (result: { requireApproval: boolean }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/settings/require-approval"] });
      toast({ title: result.requireApproval ? "Approval required" : "Approval disabled", description: result.requireApproval ? "Technicians must get approval for time changes" : "Time changes are applied immediately for all users" });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const requireApproval = data?.requireApproval ?? true;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" />
          Time Change Approval
        </CardTitle>
        <CardDescription>
          Control whether technician time changes require admin approval
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium" id="require-approval-label">Require approval for time changes</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {requireApproval
                ? "Technicians must wait for admin approval before clock-in/clock-out changes take effect"
                : "All time changes are applied immediately without admin approval"}
            </p>
          </div>
          <Switch
            checked={requireApproval}
            onCheckedChange={(checked) => mutation.mutate(checked)}
            disabled={mutation.isPending}
            aria-labelledby="require-approval-label" data-testid="switch-require-approval"
          />
        </div>
      </CardContent>
    </Card>
  );
}

// Job clock-ins (on-site, service call, consultation) need a project, so hours count toward the job's labor
// (plan 5.7 labor variance; MNY-054). A company setting, on by default.
function RequireProjectCard() {
  const { toast } = useToast();
  const { data } = useQuery<{ requireProject: boolean }>({ queryKey: ["/api/settings/require-project"] });
  const mutation = useMutation({
    mutationFn: async (requireProject: boolean) => {
      const res = await apiRequest("PUT", "/api/admin/settings/require-project", { requireProject });
      if (!res.ok) throw new Error((await res.json()).message || "Failed to update");
      return res.json() as Promise<{ requireProject: boolean }>;
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/require-project"] });
      toast({ title: result.requireProject ? "Project required" : "Project optional", description: result.requireProject ? "On-site, service call and consultation clock-ins need a project." : "Job clock-ins can be saved without a project." });
    },
    onError: (error: Error) => toast({ title: "Error", description: error.message, variant: "destructive" }),
  });
  const requireProject = data?.requireProject ?? true;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Clock className="h-4 w-4" />Project on job clock-ins</CardTitle>
        <CardDescription>Hours on a project count toward that job's labor budget</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium" id="require-project-label">Require a project for on-site, service call and consultation</p>
            <p className="text-xs text-muted-foreground mt-0.5">{requireProject ? "Clock-in asks for the job" : "The job is optional"}</p>
          </div>
          <Switch checked={requireProject} onCheckedChange={(checked) => mutation.mutate(checked)} disabled={mutation.isPending} aria-labelledby="require-project-label" data-testid="switch-require-project" />
        </div>
      </CardContent>
    </Card>
  );
}

interface McpAuditEvent {
  id: string;
  action: string;
  toolName?: string;
  outcome?: string;
  createdAt: string;
  targetType?: string | null;
  targetId?: string | null;
}

function formatMcpDate(value?: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function McpActivityCard() {
  const [open, setOpen] = useState(false);
  const { data: audit = [], isLoading, isError, refetch } = useQuery<McpAuditEvent[]>({
    queryKey: ["/api/admin/mcp/audits", "50"],
    enabled: open,
    staleTime: 0,
    queryFn: async () => {
      const response = await timeclockFetch("/api/admin/mcp/audits?limit=50", { credentials: "include" });
      if (!response.ok) throw new Error("Failed to load MCP audit history");
      return response.json();
    },
  });

  return (
    <Card>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger
          className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left font-semibold tracking-tight hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
          data-testid="toggle-mcp-activity"
        >
          <History className="size-4 shrink-0" />
          Recent MCP activity
          <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent data-testid="mcp-activity">
            {isLoading ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading activity…
              </p>
            ) : isError ? (
              <p role="alert" className="text-sm text-muted-foreground">
                Couldn’t load activity. <Button type="button" variant="link" size="inline" onClick={() => void refetch()}>Try again</Button>
              </p>
            ) : audit.length === 0 ? (
              <p className="text-sm text-muted-foreground">No MCP activity recorded yet.</p>
            ) : (
              <ul aria-label="Last 50 events" className="max-h-64 divide-y divide-line overflow-y-auto border-t border-line">
                {audit.map((event) => (
                  <li key={event.id} className="space-y-1 py-2.5 text-xs" data-testid={`mcp-audit-${event.id}`}>
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{event.toolName || event.action}</span>
                      <Badge variant="secondary">{event.outcome || "completed"}</Badge>
                    </div>
                    {(event.targetType || event.targetId) && (
                      <p className="text-muted-foreground [overflow-wrap:anywhere]">
                        {[event.targetType, event.targetId].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    <time className="block text-muted-foreground" dateTime={event.createdAt}>{formatMcpDate(event.createdAt)}</time>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

export default function Settings({ user }: SettingsProps) {
  const { toast } = useToast();
  const [newEmail, setNewEmail] = useState("");

  const { data: status, isLoading: statusLoading } = useQuery<CalendarStatus>({
    queryKey: ["/api/calendar/status"],
    staleTime: 0,
  });

  const { data: excludedData, isError: excludedError, refetch: reloadExclusions } = useQuery<{ emails: string[] }>({
    queryKey: ["/api/settings/excluded-emails"],
    enabled: user.role === "admin" && !!status?.connected,
  });

  const { data: reminderTimes } = useQuery<{ clockInReminderTime: string; clockOutReminderTime: string }>({
    queryKey: ["/api/settings/reminder-times"],
  });

  const { data: driveTimeData } = useQuery<{ driveTimeAllowance: number }>({
    queryKey: ["/api/settings/drive-time-allowance"],
  });

  const { data: notifPrefs } = useQuery<NotificationPrefs>({
    queryKey: ["/api/settings/notification-preferences"],
  });

  const updateNotifPrefsMutation = useMutation({
    mutationFn: async (prefs: Partial<NotificationPrefs>) => {
      const res = await apiRequest("PUT", "/api/settings/notification-preferences", prefs);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/notification-preferences"] });
      toast({ title: "Notification preference updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const updateDriveTimeMutation = useMutation({
    mutationFn: async (minutes: number) => {
      const res = await apiRequest("PUT", "/api/settings/drive-time-allowance", { driveTimeAllowance: minutes });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/drive-time-allowance"] });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      toast({ title: "Drive time allowance updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const updateReminderTimesMutation = useMutation({
    mutationFn: async (times: { clockInReminderTime?: string; clockOutReminderTime?: string }) => {
      const res = await apiRequest("PUT", "/api/settings/reminder-times", times);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/reminder-times"] });
      toast({ title: "Reminder times updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  const excludedEmails = excludedData?.emails || [];

  const updateExcludedMutation = useMutation({
    mutationFn: async (emails: string[]) => {
      const res = await apiRequest("PUT", "/api/settings/excluded-emails", { emails });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: (data: { emails: string[] }) => {
      queryClient.setQueryData(["/api/settings/excluded-emails"], data);
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const addEmail = () => {
    const email = newEmail.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast({
        title: "Invalid email",
        description: "Please enter a valid email address.",
        variant: "destructive",
      });
      return;
    }
    if (excludedEmails.includes(email)) {
      toast({
        title: "Already added",
        description: "This email is already in the exclusion list.",
        variant: "destructive",
      });
      return;
    }
    updateExcludedMutation.mutate([...excludedEmails, email], { onSuccess: () => setNewEmail("") });
  };

  const removeEmail = (emailToRemove: string) => {
    updateExcludedMutation.mutate(excludedEmails.filter(e => e !== emailToRemove));
  };

  const params = new URLSearchParams(useSearch());
  const reportsFirst = params.get("section") === "reports";
  const reportSettings = canAdjustTimes(user.role) && (
    <ReportWorkerSettings key={reportsFirst ? "reports" : "report-settings"} userId={user.id} defaultOpen={reportsFirst} />
  );
  const leaveFirst = params.get("section") === "leave";
  const payrollFirst = params.get("section") === "payroll";
  const workerId = payrollFirst ? params.get("worker") : null;
  const paySettings = user.role === "admin" && (
    <PaySettingsCard key={payrollFirst ? `payroll-${workerId}` : "payroll"} defaultOpen={payrollFirst} workerId={workerId} />
  );
  const leaveSettings = user.role === "admin" && (
    <AdminPtoSettings key={leaveFirst ? "leave" : "settings"} defaultOpen={leaveFirst} />
  );
  return (
    <div className="px-4 pt-3 md:p-6 space-y-3 md:space-y-4">
      <div>
        <PageHeader title="Settings" />
        <p className="text-muted-foreground text-sm mt-1">
          {user.role === "admin" ? "Company rules, alerts and calendar access" : "Calendar access and reminders"}
        </p>
      </div>

      {reportsFirst && reportSettings}
      {leaveFirst && leaveSettings}
      {payrollFirst && paySettings}

      {user.role === "admin" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4" />
              Reminder Times
            </CardTitle>
            <CardDescription>
              Set when the daily clock-in and clock-out reminders are sent to all technicians
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium" data-testid="label-clockin-time">Clock-In Reminder</label>
                <Select
                  value={reminderTimes?.clockInReminderTime || "09:00"}
                  onValueChange={(value) => updateReminderTimesMutation.mutate({ clockInReminderTime: value })}
                >
                  <SelectTrigger aria-label="Clock-in reminder" data-testid="select-clockin-time">
                    <SelectValue placeholder="Select time" />
                  </SelectTrigger>
                  <SelectContent>
                    {timeOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} data-testid={`option-clockin-${opt.value}`}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  One reminder is sent at this time for all technicians
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" data-testid="label-clockout-time">Clock-Out Reminder</label>
                <Select
                  value={reminderTimes?.clockOutReminderTime || "17:00"}
                  onValueChange={(value) => updateReminderTimesMutation.mutate({ clockOutReminderTime: value })}
                >
                  <SelectTrigger aria-label="Clock-out reminder" data-testid="select-clockout-time">
                    <SelectValue placeholder="Select time" />
                  </SelectTrigger>
                  <SelectContent>
                    {timeOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} data-testid={`option-clockout-${opt.value}`}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  One reminder is sent at this time for all technicians
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {user.role === "admin" && <ApprovalToggleCard />}

      {user.role === "admin" && <RequireProjectCard />}

      {!leaveFirst && leaveSettings}
      {!payrollFirst && paySettings}
      {!reportsFirst && reportSettings}

      {user.role === "admin" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="h-4 w-4" />
              Company notifications
            </CardTitle>
            <CardDescription>
              These switches control Timeclock alerts across the company, in ProTech OS and on phones.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="-my-2 divide-y divide-line">
              {[
                { key: "notifyClockEvents" as const, label: "Clock In / Clock Out", description: "Notify when technicians clock in or out" },
                { key: "notifyReminders" as const, label: "Reminders", description: "Daily clock-in/out reminders" },
                { key: "notifyApprovals" as const, label: "Approval Requests", description: "Alerts for time change requests needing approval" },
                { key: "notifyDriveAlerts" as const, label: "Drive Time Alerts", description: "Alert when drive time exceeds 3 hours in a day" },
                { key: "notifyCalendarDigest" as const, label: "Calendar Digest", description: "Weekday schedule at 7 AM Eastern" },
              ].map((item) => (
                <div key={item.key} className="flex items-center justify-between gap-4 py-2" data-testid={`toggle-row-${item.key}`}>
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium">{item.label}</div>
                    <div className="text-xs text-muted-foreground">{item.description}</div>
                  </div>
                  <Switch
                    checked={notifPrefs?.[item.key] ?? true}
                    onCheckedChange={(checked) => updateNotifPrefsMutation.mutate({ [item.key]: checked })}
                    aria-label={item.label} data-testid={`switch-${item.key}`}
                  />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {user.role === "admin" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Car className="h-4 w-4" />
              Drive Time Allowance
            </CardTitle>
            <CardDescription>
              Set how many unpaid minutes apply to each commute (morning to the first warehouse or job arrival,
              evening from the last job). Drive after reaching a warehouse and drives between jobs are fully paid.
              The maximum unpaid drive per day is twice this allowance.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <label className="text-sm font-medium" data-testid="label-drive-time">Unpaid Minutes Per Commute (Each Way)</label>
              <Select
                value={String(driveTimeData?.driveTimeAllowance ?? 45)}
                onValueChange={(value) => updateDriveTimeMutation.mutate(Number(value))}
              >
                <SelectTrigger aria-label="Unpaid minutes per commute (each way)" data-testid="select-drive-time" className="w-full sm:w-48">
                  <SelectValue placeholder="Select minutes" />
                </SelectTrigger>
                <SelectContent>
                  {[0, 15, 30, 45, 60, 75, 90, 105, 120].map((mins) => (
                    <SelectItem key={mins} value={String(mins)} data-testid={`option-drive-${mins}`}>
                      {mins === 0 ? "0 min (count all drive time)" : `${mins} min`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Company default is 45 minutes per commute. Morning drive becomes paid after the first warehouse or
                job arrival. Evening drive after the last job gets the same allowance unpaid; any time beyond it is paid.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calendar className="h-4 w-4" />
            Google Calendar
          </CardTitle>
          <CardDescription>
            Time Clock admins can view the company’s shared calendars.{" "}
            {status?.canConfigure && (
              <Button asChild variant="link" size="inline" className="inline">
                <a href={status.managedIn ?? "/admin/integrations?section=google_calendar"} data-testid="link-calendar-admin">Manage shared calendars</a>
              </Button>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {statusLoading ? (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : status?.connected ? (
            <div className="flex items-center gap-3" data-testid="section-calendar-connected">
              <div className="flex shrink-0">
                <CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
              </div>
              <div className="min-w-0">
                <p className="font-medium">Connected</p>
                {status.email && (
                  <p className="text-sm text-muted-foreground break-all" data-testid="text-calendar-email">{status.email}</p>
                )}
                {status.lastSyncAt && (
                  <p className="text-xs text-muted-foreground" data-testid="text-calendar-last-read">Last read {new Date(status.lastSyncAt).toLocaleString()}</p>
                )}
                {status.lastError && <p className="text-xs text-destructive" data-testid="text-calendar-last-error">Last error: {status.lastError}</p>}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <div className="flex shrink-0">
                <Calendar className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="min-w-0">
                <p className="font-medium">Not connected</p>
                <p className="text-sm text-muted-foreground" data-testid="text-calendar-status">{status?.message ?? "An OS admin can select work calendars in Settings → Google Calendar."}</p>
              </div>
            </div>
          )}
          {user.role === "admin" && status?.connected && (
            <section className="mt-4 space-y-2 border-t border-line pt-4" aria-labelledby="digest-exclusions">
              <h3 id="digest-exclusions" className="text-sm font-medium">Hide events from the calendar digest</h3>
              <p className="text-[13px] leading-[18px] text-muted-foreground">
                Events with these guests stay on the calendar but skip the 7 AM weekday digest.
                The digest uses the list of the admin who connected Google Calendar, or a backup admin if needed.
              </p>
              {excludedError ? (
                <p role="alert" className="text-sm text-muted-foreground">
                  Couldn’t load your list. <Button type="button" variant="link" size="inline" onClick={() => void reloadExclusions()}>Try again</Button>
                </p>
              ) : (
                <form className="flex max-w-md items-center gap-2" onSubmit={(event) => { event.preventDefault(); addEmail(); }}>
                  <Input
                    type="email"
                    aria-label="Guest email for your exclusion list"
                    placeholder="Guest email"
                    value={newEmail}
                    disabled={!excludedData || updateExcludedMutation.isPending}
                    onChange={(event) => setNewEmail(event.target.value)}
                    data-testid="input-excluded-email"
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={!excludedData || updateExcludedMutation.isPending || !newEmail.trim()}
                    data-testid="button-add-excluded-email"
                  >
                    <Plus className="size-4" /> Add
                  </Button>
                </form>
              )}
              {excludedEmails.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {excludedEmails.map((email) => (
                    <Badge key={email} variant="secondary" className="max-w-full pr-0.5" data-testid={`badge-excluded-email-${email}`}>
                      <span className="whitespace-normal [overflow-wrap:anywhere]">{email}</span>
                      <IconButton
                        icon={X}
                        aria-label={`Remove ${email}`}
                        onClick={() => removeEmail(email)}
                        disabled={updateExcludedMutation.isPending}
                        testId={`button-remove-email-${email}`}
                      />
                    </Badge>
                  ))}
                </div>
              )}
            </section>
          )}
        </CardContent>
      </Card>

      {user.role === "admin" && <McpActivityCard />}
    </div>
  );
}
