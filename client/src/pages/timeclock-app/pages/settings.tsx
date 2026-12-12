import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest, timeclockFetch } from "@/pages/timeclock-app/lib/queryClient";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Input } from "@/pages/timeclock-app/components/ui/input";
import { Badge } from "@/pages/timeclock-app/components/ui/badge";
import { Link2, Link2Off, Loader2, CheckCircle, Calendar, Send, X, Plus, UserX, Clock, Bell, Car, BellRing, ShieldCheck, KeyRound, Copy, Ban } from "lucide-react";
import { Switch } from "@/pages/timeclock-app/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/pages/timeclock-app/components/ui/select";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { AdminPtoSettings } from "@/pages/timeclock-app/components/admin-pto-settings";
import { useState } from "react";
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
  // ProTech OS: Google Calendar is not connected yet (Q9)
  available?: boolean;
  message?: string;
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
          <ShieldCheck className="h-5 w-5" />
          Time Change Approval
        </CardTitle>
        <CardDescription>
          Control whether technician time changes require admin approval
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Require approval for time changes</p>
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
            data-testid="switch-require-approval"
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
        <CardTitle className="flex items-center gap-2"><Clock className="h-5 w-5" />Project on job clock-ins</CardTitle>
        <CardDescription>Hours on a project count toward that job's labor budget</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Require a project for on-site, service call and consultation</p>
            <p className="text-xs text-muted-foreground mt-0.5">{requireProject ? "Clock-in asks for the job" : "The job is optional"}</p>
          </div>
          <Switch checked={requireProject} onCheckedChange={(checked) => mutation.mutate(checked)} disabled={mutation.isPending} data-testid="switch-require-project" />
        </div>
      </CardContent>
    </Card>
  );
}

interface McpAccount {
  id: string;
  name: string;
  scopes?: string[];
  createdAt: string;
  lastUsedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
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

// ProTech OS: bots use ProTech OS bot tokens on the one ProTech OS MCP endpoint (plan §5); the app's own
// credentials are not issued here. The record of the bots' Timeclock tool calls stays (TCK-172).
function GrokbotMcpAccessCard() {
  const { data: audit = [], isLoading: auditLoading } = useQuery<McpAuditEvent[]>({
    queryKey: ["/api/admin/mcp/audits", "50"],
    queryFn: async () => {
      const response = await timeclockFetch("/api/admin/mcp/audits?limit=50", { credentials: "include" });
      if (!response.ok) throw new Error("Failed to load MCP audit history");
      return response.json();
    },
  });

  return (
    <Card data-testid="card-grokbot-mcp">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-5 w-5" />
          Grokbot MCP Access
        </CardTitle>
        <CardDescription>
          Connect your private Grokbot to Timeclock with administrator-level business tools.
          Credentials are separate from your browser login and can be revoked at any time.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1">
          <div className="font-medium">Connection details</div>
          <div className="text-muted-foreground">
            MCP endpoint: <code className="text-foreground">/mcp</code> · Transport: Streamable HTTP · Authentication: Bearer token
          </div>
          <div className="text-xs text-muted-foreground" data-testid="text-mcp-protech-tokens">
            Create the token in ProTech OS under <a className="underline" href="/admin/tokens">Admin → Bot tokens</a> with the
            {" "}<code>timeclock:read</code> (and <code>timeclock:write</code>) scopes, for a user with Timeclock manage access.
            The tools keep their names with a <code>timeclock_</code> prefix. Never put tokens in URLs or source code.
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="font-medium text-sm">Recent MCP activity</div>
            <span className="text-xs text-muted-foreground">Last 50 events</span>
          </div>
          {auditLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading activity…</div>
          ) : audit.length === 0 ? (
            <p className="text-sm text-muted-foreground">No MCP activity recorded yet.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y rounded-md border">
              {audit.map((event) => (
                <div key={event.id} className="flex items-start justify-between gap-3 p-2.5 text-xs" data-testid={`mcp-audit-${event.id}`}>
                  <div className="min-w-0">
                    <div className="font-medium truncate">{event.toolName || event.action}</div>
                    {(event.targetType || event.targetId) && (
                      <div className="text-muted-foreground truncate">
                        {[event.targetType, event.targetId].filter(Boolean).join(": ")}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-right text-muted-foreground">
                    <div>{event.outcome || "completed"}</div>
                    <div>{formatMcpDate(event.createdAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function Settings({ user }: SettingsProps) {
  const { toast } = useToast();
  const [newEmail, setNewEmail] = useState("");

  const { data: status, isLoading: statusLoading } = useQuery<CalendarStatus>({
    queryKey: ["/api/calendar/status"],
  });

  const { data: excludedData } = useQuery<{ emails: string[] }>({
    queryKey: ["/api/settings/excluded-emails"],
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

  const connectMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("GET", "/api/calendar/connect");
      const data = await res.json();
      return data.url;
    },
    onSuccess: (url: string) => {
      window.location.href = url;
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to connect calendar. Please try again.",
        variant: "destructive",
      });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", "/api/calendar/disconnect");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/calendar/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/calendar/events"] });
      toast({
        title: "Disconnected",
        description: "Your Google Calendar has been disconnected.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to disconnect calendar. Please try again.",
        variant: "destructive",
      });
    },
  });

  const sendDigestMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/calendar-digest");
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to send digest");
      }
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Digest sent",
        description: `Today's schedule (${data.eventCount} event${data.eventCount !== 1 ? "s" : ""}) has been shared to Slack.`,
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to send",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateExcludedMutation = useMutation({
    mutationFn: async (emails: string[]) => {
      const res = await apiRequest("PUT", "/api/settings/excluded-emails", { emails });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to update");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/settings/excluded-emails"] });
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
    updateExcludedMutation.mutate([...excludedEmails, email]);
    setNewEmail("");
  };

  const removeEmail = (emailToRemove: string) => {
    updateExcludedMutation.mutate(excludedEmails.filter(e => e !== emailToRemove));
  };

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Manage your account settings and integrations
        </p>
      </div>

      {user.role === "admin" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Reminder Times
            </CardTitle>
            <CardDescription>
              Set when the daily clock-in and clock-out reminders are sent to all technicians
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium" data-testid="label-clockin-time">Clock-In Reminder</label>
                <Select
                  value={reminderTimes?.clockInReminderTime || "09:00"}
                  onValueChange={(value) => updateReminderTimesMutation.mutate({ clockInReminderTime: value })}
                >
                  <SelectTrigger data-testid="select-clockin-time">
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
              <div className="space-y-2">
                <label className="text-sm font-medium" data-testid="label-clockout-time">Clock-Out Reminder</label>
                <Select
                  value={reminderTimes?.clockOutReminderTime || "17:00"}
                  onValueChange={(value) => updateReminderTimesMutation.mutate({ clockOutReminderTime: value })}
                >
                  <SelectTrigger data-testid="select-clockout-time">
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

      {user.role === "admin" && <AdminPtoSettings />}

      {user.role === "admin" && (
        <GrokbotMcpAccessCard />
      )}

      {user.role === "admin" && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="h-5 w-5" />
              Notifications
            </CardTitle>
            <CardDescription>
              Turn individual notifications on or off (ProTech OS notifications, in the app and on phones; these
              replaced the Slack posts) for the whole company
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {[
                { key: "notifyClockEvents" as const, label: "Clock In / Clock Out", description: "Notify when technicians clock in or out" },
                { key: "notifyReminders" as const, label: "Reminders", description: "Daily clock-in/out reminders" },
                { key: "notifyApprovals" as const, label: "Approval Requests", description: "Alerts for time change requests needing approval" },
                { key: "notifyDriveAlerts" as const, label: "Drive Time Alerts", description: "Alert when drive time exceeds 3 hours in a day" },
                { key: "notifyCalendarDigest" as const, label: "Calendar Digest", description: "Daily calendar schedule" },
              ].map((item) => (
                <div key={item.key} className="flex items-center justify-between gap-4" data-testid={`toggle-row-${item.key}`}>
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium">{item.label}</div>
                    <div className="text-xs text-muted-foreground">{item.description}</div>
                  </div>
                  <Switch
                    checked={notifPrefs?.[item.key] ?? true}
                    onCheckedChange={(checked) => updateNotifPrefsMutation.mutate({ [item.key]: checked })}
                    data-testid={`switch-${item.key}`}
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
              <Car className="h-5 w-5" />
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
                <SelectTrigger data-testid="select-drive-time" className="w-full sm:w-48">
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
            <Calendar className="h-5 w-5" />
            Google Calendar
          </CardTitle>
          <CardDescription>
            Connect your personal Google Calendar to view events alongside your time entries
          </CardDescription>
        </CardHeader>
        <CardContent>
          {statusLoading ? (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : status?.connected ? (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
                  <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <p className="font-medium">Connected</p>
                  {status.email && (
                    <p className="text-sm text-muted-foreground">{status.email}</p>
                  )}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => disconnectMutation.mutate()}
                disabled={disconnectMutation.isPending}
                data-testid="button-disconnect-calendar"
              >
                {disconnectMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : (
                  <Link2Off className="h-4 w-4 mr-2" />
                )}
                Disconnect
              </Button>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center">
                  <Calendar className="h-5 w-5 text-muted-foreground" />
                </div>
                <div>
                  <p className="font-medium">Not connected</p>
                  <p className="text-sm text-muted-foreground" data-testid="text-calendar-status">{status?.message ?? "Link your Google account"}</p>
                </div>
              </div>
              <Button
                size="sm"
                onClick={() => connectMutation.mutate()}
                disabled={connectMutation.isPending || status?.available === false}
                data-testid="button-connect-calendar"
              >
                {connectMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : (
                  <Link2 className="h-4 w-4 mr-2" />
                )}
                Connect
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {user.role === "admin" && status?.connected && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Send className="h-5 w-5" />
              Slack Calendar Digest
            </CardTitle>
            <CardDescription>
              Share today's calendar events with your team on Slack
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm text-muted-foreground">
                  Your calendar events are automatically sent to Slack every day at 7 AM.
                  You can also send them manually using the button below.
                </p>
              </div>
              <Button
                onClick={() => sendDigestMutation.mutate()}
                disabled={sendDigestMutation.isPending}
                data-testid="button-send-slack-digest"
              >
                {sendDigestMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : (
                  <Send className="h-4 w-4 mr-2" />
                )}
                Send to Slack
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {user.role === "admin" && status?.connected && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UserX className="h-5 w-5" />
              Digest Guest Exclusions
            </CardTitle>
            <CardDescription>
              Events that include any of these email addresses as guests will be excluded from the Slack digest.
              Use this to hide events shared with your technicians since they already know about those.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-2">
              <Input
                type="email"
                placeholder="Enter email to exclude..."
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addEmail();
                  }
                }}
                data-testid="input-excluded-email"
              />
              <Button
                size="sm"
                onClick={addEmail}
                disabled={updateExcludedMutation.isPending || !newEmail.trim()}
                data-testid="button-add-excluded-email"
              >
                {updateExcludedMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
              </Button>
            </div>

            {excludedEmails.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {excludedEmails.map((email) => (
                  <Badge key={email} variant="secondary" className="gap-1 pr-1" data-testid={`badge-excluded-email-${email}`}>
                    {email}
                    <button
                      onClick={() => removeEmail(email)}
                      className="ml-1 rounded-full p-0.5 hover-elevate"
                      data-testid={`button-remove-email-${email}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                No emails excluded yet. Add email addresses above to filter events from the digest.
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
