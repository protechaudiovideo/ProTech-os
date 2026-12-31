import { useQuery, useMutation } from '@tanstack/react-query';
import { queryClient, apiRequest } from './timeclock-app/lib/queryClient';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { Bell, BellRing } from 'lucide-react';

interface NotificationPrefs {
  notifyClockEvents: boolean;
  notifyReminders: boolean;
  notifyApprovals: boolean;
  notifyCalendarDigest: boolean;
  notifyDriveAlerts: boolean;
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

export function TimeclockTeamAlerts() {
  const { toast } = useToast();
  const { data: reminderTimes, isError: timesFailed } = useQuery<{ clockInReminderTime: string; clockOutReminderTime: string }>({
    queryKey: ["/api/settings/reminder-times"],
  });

  const { data: notifPrefs, isError: prefsFailed } = useQuery<NotificationPrefs>({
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
      void queryClient.invalidateQueries({ queryKey: ["/api/settings/notification-preferences"] });
      toast({ title: "Notification preference updated" });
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
      void queryClient.invalidateQueries({ queryKey: ["/api/settings/reminder-times"] });
      toast({ title: "Reminder times updated" });
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    },
  });

  if (prefsFailed || timesFailed) return <p role="alert">Could not load company alerts. Try reopening Timeclock notifications.</p>;
  if (!notifPrefs || !reminderTimes) return <p role="status">Loading company alerts…</p>;
  return <>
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
                { key: "notifyReminders" as const, label: "Reminders", description: "Use the shift rules below for selected employees" },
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
                    disabled={updateNotifPrefsMutation.isPending} checked={notifPrefs[item.key]}
                    onCheckedChange={(checked) => updateNotifPrefsMutation.mutate({ [item.key]: checked })}
                    aria-label={item.label} data-testid={`switch-${item.key}`}
                  />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
    <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4" />
              Shift reminders
            </CardTitle>
            <CardDescription>
              Weekdays only. Enable Reminders above and select staff in Users.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <p className="text-sm font-medium">Clock in</p>
                <p className="text-xs text-ink-muted">Once at first arrival if no time is logged.</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" data-testid="label-clockout-time">Clock out after</label>
                <Select
                  disabled={updateReminderTimesMutation.isPending} value={reminderTimes.clockOutReminderTime || "17:00"}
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
                  Once after 10 hours, if still working. Eastern time.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
  </>;
}
