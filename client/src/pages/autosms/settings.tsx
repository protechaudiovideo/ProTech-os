import { PageHeader } from '@/components/page-chrome';
// Auto SMS Settings (protech-auto-sms `client/src/pages/settings.tsx`): the same tabs, cards and single Save button.
// Changed for ProTech OS:
//  - General: the Slack card is now "Notifications": confirmations and reschedule requests are ProTech OS
//    notifications (D-16)
//  - SMS: the ClickSend username, API key and from number are Vercel settings now (A-SMS-04); the card shows
//    whether each is set, never the key, and whether ProTech OS texting is on
//  - Schedule: the quiet-hours help text says what really happens (A-SMS-13) and the job interval is labelled as
//    what it does (A-SMS-16: how early a text may go; the job runs every 10 minutes)
//  - Calendar: uses the one Google Calendar connected in Admin → Integrations (D-44); this tab picks which of
//    those calendars Auto SMS imports (none ticked = all of them), the keyword filters and auto-sync
//  - access: changing settings, rules and removing opt-outs need Auto SMS "manage"; adding an opt-out needs "edit"
import { LoadError } from '@/components/load-error';
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { FieldStack } from "@/components/ui/field-stack";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { SectionTabs } from "@/components/ui/section-picker";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Settings as SettingsIcon,
  Save,
  Send,
  Shield,
  Phone,
  Building2,
  Clock,
  Power,
  Trash2,
  Plus,
  Calendar,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Loader2,
  Filter,
  X,
  MessageSquare,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "./lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatPhone } from "@shared/autosms/format";
import { displayTimezone } from "./lib/format-date";
import type { SmsOptOut as OptOut, SmsRule as SchedulingRule, SmsTemplate as Template } from "@shared/schema";
import { delivery } from "./lib/delivery";
import type { SettingsView as Settings } from "./AutoSmsApp";
import { SMS_TIMEZONES } from "@shared/autosms/format";
import { useAuth } from "@/hooks/use-auth";
import { useSmsAccess } from "./lib/access";

const TIMEZONES = SMS_TIMEZONES;
const sections = [
  { value: "general", label: "General", icon: SettingsIcon, testId: "tab-general" },
  { value: "clicksend", label: "SMS", icon: MessageSquare, testId: "tab-clicksend" },
  { value: "scheduling", label: "Schedule", icon: Clock, testId: "tab-scheduling" },
  { value: "rules", label: "Rules", icon: Filter, testId: "tab-rules" },
  { value: "calendar", label: "Calendar", icon: Calendar, testId: "tab-calendar" },
  { value: "optouts", label: "Opt-Outs", icon: Shield, testId: "tab-optouts" },
];

export default function SettingsPage() {
  const { toast } = useToast();
  const { canEdit, canManage } = useSmsAccess();

  const { data: settings, isLoading, error, refetch } = useQuery<Settings>({
    queryKey: ["/api/autosms/settings"],
  });

  const { data: optOuts = [], error: optError, refetch: retryOptOuts, isLoading: loadingOptOuts } = useQuery<OptOut[]>({
    queryKey: ["/api/autosms/opt-outs"],
  });

  const [form, setForm] = useState<Partial<Settings>>({});
  const [section, setSection] = useState("general");
  const [testPhone, setTestPhone] = useState("");
  const [newOptOut, setNewOptOut] = useState("");

  useEffect(() => {
    if (settings) {
      setForm(settings);
    }
  }, [settings]);

  const saveMutation = useMutation({
    mutationFn: () => apiRequest("PATCH", "/api/autosms/settings", form),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/calendar/status"] });
      toast({ title: "Settings saved" });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const testSmsMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/autosms/test-sms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: testPhone }),
      });
      const data = await res.json();
      if (data.held) return data;
      if (!res.ok || !data.success) {
        throw new Error(data.error || data.message || "Failed to send test SMS");
      }
      return data;
    },
    onSuccess: (data) => {
      if (data?.held) {
        toast({ title: "Test SMS held", description: data.error });
      } else {
        toast({ title: "Test SMS sent successfully!", description: "Check your phone for the message." });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/messages"] });
    },
    onError: (err: Error) => {
      toast({ title: "Test SMS failed", description: err.message, variant: "destructive" });
    },
  });

  const addOptOutMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/autosms/opt-outs", { phone: newOptOut }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/opt-outs"] });
      setNewOptOut("");
      toast({ title: "Phone added to opt-out list" });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const removeOptOutMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/autosms/opt-outs/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/opt-outs"] });
      toast({ title: "Phone removed from opt-out list" });
    },
  });

  const updateField = (key: string, value: any) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  if (error) return <LoadError label="Auto SMS settings" error={error} retry={() => void refetch()} />;
  if (isLoading || !settings) {
    return (
      <div className="p-6 space-y-6 max-w-4xl mx-auto">
        <Skeleton className="h-8 w-48" />
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-40 w-full" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6 max-w-4xl mx-auto">
      <PageHeader title="Settings" testId="text-settings-title"
        actions={
          <Button
            className={["optouts","rules","clicksend"].includes(section) ? "hidden" : undefined}
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending || !canManage || JSON.stringify(form) === JSON.stringify(settings)}
            size="sm"
            data-testid="button-save-settings"
          >
            <Save className="w-4 h-4 mr-2" />
            {saveMutation.isPending ? "Saving..." : "Save"}
          </Button>
        }
      />

      <Tabs value={section} onValueChange={setSection}>
        <SectionTabs
          label="SMS settings"
          options={sections}
          value={section}
          onValueChange={setSection}
          testId="section-picker-autosms"
        />

        <TabsContent value="general" className="mt-4">
          <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <Building2 className="w-4 h-4" />
                Company Info
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FieldStack>
                  <Label htmlFor="sms-company-name">Company Name</Label>
                  <Input id="sms-company-name"
                    value={form.companyName || ""}
                    onChange={(e) => updateField("companyName", e.target.value)}
                    data-testid="input-company-name"
                  />
                </FieldStack>
                <FieldStack>
                  <Label htmlFor="sms-sender-name">Sender Name</Label>
                  <Input id="sms-sender-name"
                    value={form.senderName || ""}
                    onChange={(e) => updateField("senderName", e.target.value)}
                    data-testid="input-sender-name"
                  />
                </FieldStack>
              </div>
              <FieldStack>
                <Label htmlFor="sms-timezone">Default Timezone</Label>
                <Select
                  value={form.defaultTimezone || "America/New_York"}
                  onValueChange={(v) => updateField("defaultTimezone", v)}
                >
                  <SelectTrigger id="sms-timezone" data-testid="select-timezone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TIMEZONES.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        {tz.replace(/_/g, " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldStack>
            </div>
          </div>

          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <Power className="w-4 h-4" />
                Delivery preferences
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="font-medium text-sm">Enable Auto SMS</p>
                  <p className="text-xs text-muted-foreground">Subject to company texting and provider availability.</p>
                </div>
                <Switch
                  aria-label="Enable Auto SMS" checked={form.globalSendEnabled || false}
                  onCheckedChange={(v) => updateField("globalSendEnabled", v)}
                  data-testid="switch-global-send"
                />
              </div>
              <Separator />
              <FieldStack>
                <Label htmlFor="sms-mode">Configured mode</Label>
                <Select
                  value={form.sendMode || "dry_run"}
                  onValueChange={(v) => updateField("sendMode", v)}
                >
                  <SelectTrigger id="sms-mode" aria-describedby="sms-delivery-help" data-testid="select-send-mode">
                    <SelectValue>{form.sendMode === "auto" ? "Auto Send" : form.sendMode === "manual_approval" ? "Manual approval" : "Dry run"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto Send (sends automatically)</SelectItem>
                    <SelectItem value="manual_approval">Manual Approval (queue for review)</SelectItem>
                    <SelectItem value="dry_run">Dry Run (log only, no SMS sent)</SelectItem>
                  </SelectContent>
                </Select>
                {settings && <p id="sms-delivery-help" className="text-sm" role="status">
                  Current delivery · <strong>{delivery(settings).status}</strong>
                  {delivery(settings).status === "Held" && " — no texts will be sent."}
                  {delivery(settings).status === "Paused" && " — automatic reminders are off."}
                  {delivery(settings).status === "Log only" && " — messages are recorded without sending."}
                </p>}
              </FieldStack>
            </div>
          </div>

          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <MessageSquare className="w-4 h-4" />
                Notifications
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <p className="text-sm text-muted-foreground" data-testid="text-notifications">
                When a client confirms or requests to reschedule an appointment, everyone who can work in Auto SMS gets a ProTech OS notification (in the app and on their phone). Slack is no longer used.
              </p>
            </div>
          </div>
          </fieldset>
        </TabsContent>

        <TabsContent value="clicksend" className="mt-4 space-y-4">
          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <Phone className="w-4 h-4" />
                ClickSend connection
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <div className="divide-y divide-line rounded-xl border border-line" aria-label="Connection checks" role="group">
                <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <span>Provider credentials</span>
                  <span className="font-medium">{settings.clicksend.usernameSet && settings.clicksend.apiKeySet ? 'Configured' : 'Setup required'}</span>
                </div>
                <div className="flex items-center gap-2 p-3 text-sm" data-testid="text-outbound-state">
                  {settings?.outboundEnabled ? <CheckCircle2 className="w-4 h-4 shrink-0 text-green-600" /> : <XCircle className="w-4 h-4 shrink-0 text-muted-foreground" />}
                  {settings?.outboundEnabled ? "Texting is on in ProTech OS" : "Texting is off in ProTech OS: texts are saved as held"}
                </div>
                <div className="flex items-center gap-2 p-3 text-sm" data-testid="text-webhook-state">
                  {settings?.webhookConfigured ? <CheckCircle2 className="w-4 h-4 shrink-0 text-green-600" /> : <XCircle className="w-4 h-4 shrink-0 text-muted-foreground" />}
                  {settings?.webhookConfigured ? "Client replies (YES / NO / STOP) are received" : "Client replies are unavailable until the connection is configured."}
                </div>
              </div>
              <details className="rounded-xl bg-surface-sunk px-3">
                <DisclosureSummary data-testid="provider-details" className="py-2">Provider details</DisclosureSummary>
                <div className="space-y-3 pb-3">
                  <p className="text-xs text-muted-foreground" data-testid="text-clicksend-source">
                    ProTech OS manages this connection. Contact your administrator to change provider credentials.
                  </p>
                  <FieldStack>
                    <Label htmlFor="sms-username">ClickSend Username</Label>
                    <Input id="sms-username" readOnly tabIndex={-1} variant="readout" value={settings?.clicksend.usernameSet ? "Set" : "Not set"} data-testid="input-clicksend-username" />
                  </FieldStack>
                  <FieldStack>
                    <Label htmlFor="sms-apikey">ClickSend API Key</Label>
                    <Input id="sms-apikey" readOnly tabIndex={-1} variant="readout" value={settings?.clicksend.apiKeySet ? "••••••••" : "Not set"} data-testid="input-clicksend-apikey" />
                  </FieldStack>
                  <FieldStack>
                    <Label htmlFor="sms-from">From Phone Number</Label>
                    <Input id="sms-from" readOnly tabIndex={-1} variant="readout" value={settings?.clicksend.fromNumber || "Not set"} data-testid="input-clicksend-from" />
                  </FieldStack>
                </div>
              </details>
              <Separator />
              <fieldset disabled={!canManage} className="min-w-0 grid grid-cols-1 gap-y-1.5">
                <Label htmlFor="sms-test-phone">Send Test SMS</Label>
                <p className="text-xs text-muted-foreground">
                  {settings && delivery(settings).reason} Tests can send a real text even in dry run or when reminders are paused.
                </p>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <Input id="sms-test-phone"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="+12155551234"
                    className="sm:flex-1"
                    data-testid="input-test-phone"
                  />
                  <Button
                    onClick={() => testSmsMutation.mutate()}
                    disabled={testSmsMutation.isPending || !testPhone}
                    data-testid="button-test-sms"
                  >
                    <Send className="w-4 h-4 mr-2" />
                    {testSmsMutation.isPending ? "Sending..." : "Send Test"}
                  </Button>
                </div>
              </fieldset>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="scheduling" className="mt-4">
          <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <Clock className="w-4 h-4" />
                Quiet Hours
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <p className="text-sm text-muted-foreground">
                Delivery window · {String(form.quietHoursEnd ?? 8).padStart(2, '0')}:00 to {String(form.quietHoursStart ?? 21).padStart(2, '0')}:00 ({form.defaultTimezone || displayTimezone()})
                <span className="mt-1 block text-xs">Reminders delayed by more than an hour are marked Missed.</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FieldStack>
                  <Label htmlFor="sms-quiet-start">Don't Send After (PM)</Label>
                  <Select
                    value={String(form.quietHoursStart ?? 21)}
                    onValueChange={(v) => updateField("quietHoursStart", parseInt(v))}
                  >
                    <SelectTrigger id="sms-quiet-start" data-testid="select-quiet-start">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 12 }, (_, i) => i + 12).map((h) => (
                        <SelectItem key={h} value={String(h)}>
                          {h > 12 ? h - 12 : h}:00 {h >= 12 ? "PM" : "AM"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldStack>
                <FieldStack>
                  <Label htmlFor="sms-quiet-end">Don't Send Before (AM)</Label>
                  <Select
                    value={String(form.quietHoursEnd ?? 8)}
                    onValueChange={(v) => updateField("quietHoursEnd", parseInt(v))}
                  >
                    <SelectTrigger id="sms-quiet-end" data-testid="select-quiet-end">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
                        <SelectItem key={h} value={String(h)}>
                          {h}:00 AM
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldStack>
              </div>
              <FieldStack>
                <Label htmlFor="sms-job-interval">Early-Send Window (minutes)</Label>
                <Select
                  value={String(form.jobIntervalMinutes ?? 10)}
                  onValueChange={(v) => updateField("jobIntervalMinutes", parseInt(v))}
                >
                  <SelectTrigger id="sms-job-interval" aria-describedby="sms-window-help" data-testid="select-job-interval">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="5">5 minutes</SelectItem>
                    <SelectItem value="10">10 minutes</SelectItem>
                    <SelectItem value="15">15 minutes</SelectItem>
                  </SelectContent>
                </Select>
                <p id="sms-window-help" className="text-xs text-muted-foreground">
                  The background job runs every 10 minutes. A reminder may go out up to this many minutes before its send time.
                </p>
              </FieldStack>
            </div>
          </div>
          </fieldset>
        </TabsContent>

        <TabsContent value="rules" className="mt-4 space-y-4">
          <SchedulingRulesSection canManage={canManage} />
        </TabsContent>

        <TabsContent value="calendar" className="mt-4">
          <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <CalendarSettings
            form={form}
            updateField={updateField}
            toast={toast}
            canEdit={canEdit}
          />
          </fieldset>
        </TabsContent>

        <TabsContent value="optouts" className="mt-4 space-y-4">
          <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="px-4 pb-2 pt-3">
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
                <Shield className="w-4 h-4" />
                Opt-Out List
              </h2>
            </div>
            <div className="px-4 pb-3 space-y-4">
              <p className="text-sm text-muted-foreground">
                Phone numbers on this list will never receive automated SMS. Replies with "STOP" automatically add to this list.
              </p>
              <fieldset disabled={!canEdit} className="min-w-0 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <Label htmlFor="sms-block-number">Block number on Add</Label>
                <Input id="sms-block-number" type="tel"
                  value={newOptOut}
                  onChange={(e) => setNewOptOut(e.target.value)}
                  placeholder="Phone number to block"
                  className="sm:flex-1"
                  data-testid="input-new-optout"
                />
                <Button
                  onClick={() => addOptOutMutation.mutate()}
                  disabled={!newOptOut}
                  data-testid="button-add-optout"
                >
                  <Plus className="w-4 h-4 mr-2" />
                  Add
                </Button>
              </fieldset>
              {optError ? <LoadError label="opt-outs" error={optError} retry={() => void retryOptOuts()} /> : loadingOptOuts ? <Skeleton className="h-10" /> : optOuts.length === 0 ? (
                <p className="text-sm text-muted-foreground">No phone numbers opted out</p>
              ) : (
                <div className="space-y-2">
                  {optOuts.map((opt) => (
                    <div key={opt.id} className="flex items-center justify-between gap-4 p-2 bg-muted rounded-md">
                      <div>
                        <span className="font-medium text-sm">{formatPhone(opt.phone)}</span>
                        {opt.reason && <span className="text-xs text-muted-foreground ml-2">({opt.reason})</span>}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={!canManage}
                        onClick={() => removeOptOutMutation.mutate(opt.id)}
                        aria-label={`Remove opt-out for ${formatPhone(opt.phone)}`}
                        data-testid={`button-remove-optout-${opt.id}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

interface CalendarSettingsProps {
  form: Partial<Settings>;
  updateField: (key: string, value: any) => void;
  toast: ReturnType<typeof useToast>["toast"];
  canEdit: boolean;
}

function CalendarSettings({ form, updateField, toast, canEdit }: CalendarSettingsProps) {
  const osAdmin = useAuth().user?.isAdmin;
  const { data: calStatus, error: calendarError, refetch: retryStatus } = useQuery<{
    connected: boolean;
    message: string | null;
    account: string | null;
    managedIn: string;
    syncEnabled: boolean;
    selectedCalendars: string[];
    lastSyncAt: string | null;
  }>({
    queryKey: ["/api/autosms/calendar/status"],
    staleTime: 0,
    refetchInterval: 30000,
  });

  const { data: calendars = [], isLoading: calendarsLoading, error: listError, refetch: retryList } = useQuery<
    { id: string; summary: string; primary: boolean }[]
  >({
    queryKey: ["/api/autosms/calendar/list"],
    staleTime: 0,
    refetchInterval: 30000,
    enabled: calStatus?.connected === true,
  });

  const syncMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/autosms/calendar/sync"),
    onSuccess: async (res: any) => {
      const data = await res.json();
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/calendar/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      const parts = [`${data.created} new, ${data.updated} updated`];
      if (data.deleted > 0) parts.push(`${data.deleted} removed`);
      if (data.skippedByFilter > 0) parts.push(`${data.skippedByFilter} filtered out`);
      parts.push(`${data.total} total`);
      toast({
        title: data.partial ? "Calendar sync incomplete" : "Calendar synced",
        description: data.partial ? "Some calendars couldn’t be read. Check the selection and retry." : parts.join(" / "),
        variant: data.partial ? "destructive" : "default",
      });
    },
    onError: (err: Error) => {
      toast({ title: "Sync failed", description: err.message, variant: "destructive" });
    },
  });

  if (calendarError) return <LoadError label="calendar status" error={calendarError} retry={() => void retryStatus()} />;
  if (!calStatus) return <Skeleton className="h-20" />;

  const availableIds = new Set(calendars.map(c => c.id));
  const selectedIds = form.calendarIds ?? [];
  const hasUnavailable = !listError && !calendarsLoading && selectedIds.some(id => !availableIds.has(id));
  const unsaved = selectedIds.length !== calStatus.selectedCalendars.length ||
    selectedIds.some(id => !calStatus.selectedCalendars.includes(id));
  const toggleCalendar = (calId: string) => {
    const current = form.calendarIds || [];
    if (current.includes(calId)) {
      updateField("calendarIds", current.filter((id: string) => id !== calId));
    } else {
      updateField("calendarIds", [...current, calId]);
    }
  };

  return (
    <>
      <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div className="px-4 pb-2 pt-3">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
            <Calendar className="w-4 h-4" />
            Shared Google Calendar
          </h2>
        </div>
        <div className="px-4 pb-3 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <div className="flex items-center gap-2">
              {calStatus?.connected ? (
                <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0" />
              ) : (
                <XCircle className="w-5 h-5 text-muted-foreground shrink-0" />
              )}
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium text-sm" data-testid="text-calendar-status">
                  {calStatus?.connected ? "Connected" : "Not Connected"}
                </p>
                <p className="text-xs text-muted-foreground" data-testid="text-calendar-managed">
                  {calStatus.account && <span className="block">{calStatus.account}</span>}
                  {osAdmin ? (
                    <a href={calStatus.managedIn ?? "/admin/integrations?section=google_calendar"} className="underline" data-testid="link-calendar-admin">Manage shared calendars</a>
                  ) : "An OS admin manages calendar access."}
                </p>
                {!calStatus?.connected && <p className="text-sm">You can set the sync window before connecting. Selecting calendars requires a connection.</p>}
                {!calStatus?.connected && calStatus?.message && (
                  <p className="text-xs text-muted-foreground" data-testid="text-calendar-message">{calStatus.message}</p>
                )}
                {calStatus?.lastSyncAt && (
                  <p className="text-xs text-muted-foreground">
                    Last synced: {new Date(calStatus.lastSyncAt).toLocaleString("en-US", { timeZone: displayTimezone() })}
                  </p>
                )}
              </div>
            </div>
            {calStatus?.connected && canEdit && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => syncMutation.mutate()}
                disabled={syncMutation.isPending || unsaved || hasUnavailable || calendarsLoading || !!listError}
                className="self-start sm:self-auto"
                data-testid="button-sync-calendar"
              >
                {syncMutation.isPending ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4 mr-2" />
                )}
                Sync Now
              </Button>
            )}
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-medium text-sm">Auto-Sync</p>
              <p className="text-xs text-muted-foreground">
                Automatically pull events every 10 minutes
              </p>
            </div>
            <Switch
              aria-label="Auto-Sync"
              checked={form.calendarSyncEnabled || false}
              onCheckedChange={(v) => updateField("calendarSyncEnabled", v)}
              disabled={!calStatus?.connected}
              data-testid="switch-calendar-sync"
            />
          </div>
        </div>
      </div>

      {calStatus?.connected && (
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          <div className="px-4 pb-2 pt-3">
            <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
              <Calendar className="w-4 h-4" />
              Calendars for Auto SMS
            </h2>
          </div>
          <div className="px-4 pb-3 space-y-3">
            <p className="text-sm text-muted-foreground">
              Select specific work calendars or leave all unchecked to use every shared calendar. Save changes before syncing.
            </p>
            {hasUnavailable && (
              <div className="space-y-2 text-sm text-destructive" role="alert">
                <p>Some saved calendars are no longer shared. Choose a current calendar and remove unavailable choices before saving.</p>
                <Button size="sm" variant="outline" disabled={!selectedIds.some(id => availableIds.has(id))}
                  onClick={() => updateField("calendarIds", selectedIds.filter(id => availableIds.has(id)))}>
                  Remove unavailable choices
                </Button>
              </div>
            )}
            {listError ? <LoadError label="calendars" error={listError} retry={() => void retryList()} /> : calendarsLoading ? (
              <div className="space-y-2">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : calendars.length === 0 ? (
              <p className="text-sm text-muted-foreground">No calendars found</p>
            ) : (
              <div className="space-y-2">
                {calendars.map((cal) => {
                  const isSelected = (form.calendarIds || []).includes(cal.id);
                  return (
                    <Button surface="row"
                      type="button"
                      key={cal.id}
                      aria-pressed={isSelected}
                      className={`flex w-full items-center justify-between gap-3 p-3 text-left rounded-md border cursor-pointer ${
                        isSelected ? "border-primary bg-primary/5" : ""
                      }`}
                      onClick={() => toggleCalendar(cal.id)}
                      data-testid={`calendar-item-${cal.id}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`w-4 h-4 shrink-0 rounded-sm border flex items-center justify-center ${
                            isSelected ? "bg-primary border-primary" : "border-muted-foreground"
                          }`}
                        >
                          {isSelected && (
                            <CheckCircle2 className="w-3 h-3 text-primary-foreground" />
                          )}
                        </span>
                        <span className="text-sm font-medium [overflow-wrap:anywhere]">{cal.summary}</span>
                      </span>
                      {cal.primary && (
                        <Badge variant="secondary">Primary</Badge>
                      )}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div className="px-4 pb-2 pt-3">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
            <Filter className="w-4 h-4" />
            Event Filters
          </h2>
        </div>
        <div className="px-4 pb-3 space-y-4">
          <p className="text-sm text-muted-foreground">
            Only import events that match your keywords. Leave empty to import all events. Save settings after making changes.
          </p>

          <FieldStack>
            <Label htmlFor="sms-filter-mode">Filter Mode</Label>
            <Select
              value={form.calendarFilterMode || "include"}
              onValueChange={(v) => updateField("calendarFilterMode", v)}
            >
              <SelectTrigger id="sms-filter-mode" data-testid="select-filter-mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="include">Only include events matching keywords</SelectItem>
                <SelectItem value="exclude">Exclude events matching keywords</SelectItem>
              </SelectContent>
            </Select>
          </FieldStack>

          <FilterKeywordManager
            filters={form.calendarFilters || []}
            onChange={(filters) => updateField("calendarFilters", filters)}
          />
        </div>
      </div>

      <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
        <div className="px-4 pb-2 pt-3">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold leading-5">
            <Clock className="w-4 h-4" />
            Sync Window
          </h2>
        </div>
        <FieldStack className="px-4 pb-3">
          <Label htmlFor="sms-sync-window">Import events for the next</Label>
          <Select
            value={String(form.syncWindowDays ?? 14)}
            onValueChange={(v) => updateField("syncWindowDays", parseInt(v))}
          >
            <SelectTrigger id="sms-sync-window" data-testid="select-sync-window">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">7 days</SelectItem>
              <SelectItem value="14">14 days</SelectItem>
              <SelectItem value="21">21 days</SelectItem>
              <SelectItem value="30">30 days</SelectItem>
            </SelectContent>
          </Select>
        </FieldStack>
      </div>
    </>
  );
}

function RuleForm({ rule, onClose }: { rule?: SchedulingRule; onClose: () => void }) {
  const { toast } = useToast();
  const [eventType, setEventType] = useState<string>(rule?.eventType || "consultation");
  const [offsetHoursStr, setOffsetHoursStr] = useState(String(rule?.offsetHours ?? 24));
  const [offsetMinutesStr, setOffsetMinutesStr] = useState(String(rule?.offsetMinutes ?? 0));
  const [isActive, setIsActive] = useState(rule?.isActive ?? true);
  const [templateId, setTemplateId] = useState(rule?.templateId || "");

  const { data: templates = [] } = useQuery<Template[]>({
    queryKey: ["/api/autosms/templates"],
  });

  const filteredTemplates = templates.filter(
    (t) => !t.isReplyTemplate && (t.eventType === eventType || t.eventType === "unknown")
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const data = {
        eventType,
        offsetHours: parseInt(offsetHoursStr) || 0,
        offsetMinutes: parseInt(offsetMinutesStr) || 0,
        isActive,
        templateId: templateId || null,
      };
      if (rule) {
        return apiRequest("PATCH", `/api/autosms/rules/${rule.id}`, data);
      }
      return apiRequest("POST", "/api/autosms/rules", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/rules"] });
      toast({ title: rule ? "Rule updated" : "Rule created" });
      onClose();
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  return (
    <div className="space-y-4">
      <FieldStack>
        <Label htmlFor="sms-rule-event-type">Event Type</Label>
        <Select value={eventType} onValueChange={setEventType}>
          <SelectTrigger id="sms-rule-event-type" data-testid="select-rule-event-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="consultation">Consultation</SelectItem>
            <SelectItem value="meeting">Meeting</SelectItem>
            <SelectItem value="project">Project</SelectItem>
            <SelectItem value="service_call">Service Call</SelectItem>
            <SelectItem value="unknown">All Types</SelectItem>
          </SelectContent>
        </Select>
      </FieldStack>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FieldStack>
          <Label htmlFor="sms-rule-hours">Hours Before Event</Label>
          <Input id="sms-rule-hours"
            inputMode="numeric"
            pattern="[0-9]*"
            value={offsetHoursStr}
            onChange={(e) => setOffsetHoursStr(e.target.value.replace(/[^0-9]/g, ""))}
            data-testid="input-offset-hours"
          />
        </FieldStack>
        <FieldStack>
          <Label htmlFor="sms-rule-minutes">Minutes Before Event</Label>
          <Input id="sms-rule-minutes"
            inputMode="numeric"
            pattern="[0-9]*"
            value={offsetMinutesStr}
            onChange={(e) => setOffsetMinutesStr(e.target.value.replace(/[^0-9]/g, ""))}
            data-testid="input-offset-minutes"
          />
        </FieldStack>
      </div>

      <FieldStack>
        <Label htmlFor="sms-rule-template">Template (optional)</Label>
        <Select value={templateId} onValueChange={setTemplateId}>
          <SelectTrigger id="sms-rule-template" data-testid="select-rule-template">
            <SelectValue placeholder="Use default for event type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">Use default for event type</SelectItem>
            {filteredTemplates.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldStack>

      <div className="flex items-center gap-2">
        <Switch id="sms-rule-active" checked={isActive} onCheckedChange={setIsActive} data-testid="switch-rule-active" />
        <Label htmlFor="sms-rule-active">Active</Label>
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          data-testid="button-save-rule"
        >
          {saveMutation.isPending ? "Saving..." : rule ? "Update" : "Create"}
        </Button>
      </DialogFooter>
    </div>
  );
}

function SchedulingRulesSection({ canManage }: { canManage: boolean }) {
  const { toast } = useToast();
  const [editingRule, setEditingRule] = useState<SchedulingRule | undefined>();
  const [isOpen, setIsOpen] = useState(false);

  const { data: rules = [], isLoading, error, refetch } = useQuery<SchedulingRule[]>({
    queryKey: ["/api/autosms/rules"],
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/autosms/rules/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/rules"] });
      toast({ title: "Rule deleted" });
    },
  });

  const openEdit = (rule: SchedulingRule) => {
    setEditingRule(rule);
    setIsOpen(true);
  };

  const openNew = () => {
    setEditingRule(undefined);
    setIsOpen(true);
  };

  const handleClose = () => {
    setIsOpen(false);
    setEditingRule(undefined);
  };

  const formatOffset = (hours: number, minutes: number) => {
    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    return parts.join(" ") || "0m";
  };

  const groupedRules: Record<string, SchedulingRule[]> = {};
  for (const rule of rules) {
    const key = rule.eventType;
    if (!groupedRules[key]) groupedRules[key] = [];
    groupedRules[key].push(rule);
  }

  return (
    <>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <p className="font-medium text-sm">Scheduling Rules</p>
          <p className="text-xs text-muted-foreground">Configure when SMS messages are sent relative to events</p>
        </div>
        {canManage && <Dialog open={isOpen} onOpenChange={setIsOpen}>
          {rules.length > 0 && <DialogTrigger asChild>
            <Button variant="outline" onClick={openNew} data-testid="button-new-rule">
              <Plus className="w-4 h-4 mr-2" />
              Add Rule
            </Button>
          </DialogTrigger>}
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editingRule ? "Edit Rule" : "New Rule"}</DialogTitle>
            </DialogHeader>
            <RuleForm rule={editingRule} onClose={handleClose} />
          </DialogContent>
        </Dialog>}
      </div>

      {error ? <LoadError label="scheduling rules" error={error} retry={() => void refetch()} /> : isLoading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : rules.length === 0 ? (
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          <div className="px-4 py-3 p-12 text-center">
            <Clock className="w-12 h-12 mx-auto text-muted-foreground/50 mb-3" />
            <p className="text-muted-foreground font-medium">No scheduling rules yet</p>
            <p className="text-xs text-muted-foreground mt-1">Create rules to automatically send SMS at specific times before events</p>
            {canManage && <Button className="mt-3" onClick={openNew} data-testid="button-new-rule">Add Rule</Button>}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {Object.entries(groupedRules).map(([type, typeRules]) => (
            <div key={type}>
              <h3 className="text-sm font-semibold text-muted-foreground mb-3 capitalize">{type === "unknown" ? "All Types" : type}</h3>
              <div className="space-y-2">
                {typeRules
                  .sort((a, b) => (b.offsetHours * 60 + b.offsetMinutes) - (a.offsetHours * 60 + a.offsetMinutes))
                  .map((rule) => (
                    <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 hover-elevate" key={rule.id}>
                      <div className="px-4 py-3">
                        <div className="flex items-center justify-between gap-2 sm:gap-4">
                          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                            <div className="p-1.5 sm:p-2 rounded-md bg-primary/10 shrink-0">
                              <Clock className="w-4 h-4 text-primary" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-medium text-sm truncate">
                                {formatOffset(rule.offsetHours, rule.offsetMinutes)} before event
                              </p>
                              <p className="text-xs text-muted-foreground mt-0.5 truncate">
                                {rule.templateId ? "Uses specific template" : "Uses default template"}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                            {!rule.isActive && <Badge variant="secondary" className="hidden sm:inline-flex">Inactive</Badge>}
                            {canManage && <><Button variant="ghost" size="sm" iconOnly="always" onClick={() => openEdit(rule)} aria-label="Edit scheduling rule" data-testid={`button-edit-rule-${rule.id}`}>
                              <EditIcon />
                            </Button>
                            <Button variant="ghost" size="sm" iconOnly="always" onClick={() => deleteMutation.mutate(rule.id)}
                              aria-label={`Delete scheduling rule for ${type === 'unknown' ? 'all types' : type}, ${formatOffset(rule.offsetHours, rule.offsetMinutes)} before event`}
                              data-testid={`button-delete-rule-${rule.id}`}>
                              <Trash2 className="w-4 h-4" />
                            </Button></>}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function FilterKeywordManager({ filters, onChange }: { filters: string[]; onChange: (f: string[]) => void }) {
  const [newKeyword, setNewKeyword] = useState("");

  const addKeyword = () => {
    const trimmed = newKeyword.trim();
    if (!trimmed) return;
    if (filters.some(f => f.toLowerCase() === trimmed.toLowerCase())) return;
    onChange([...filters, trimmed]);
    setNewKeyword("");
  };

  const removeKeyword = (index: number) => {
    onChange(filters.filter((_, i) => i !== index));
  };

  return (
    <FieldStack>
      <Label htmlFor="sms-keywords">Keywords</Label>
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <Input id="sms-keywords"
          value={newKeyword}
          onChange={(e) => setNewKeyword(e.target.value)}
          placeholder="e.g. consultation, project, meeting"
          className="sm:flex-1"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addKeyword();
            }
          }}
          data-testid="input-filter-keyword"
        />
        <Button
          variant="outline"
          onClick={addKeyword}
          disabled={!newKeyword.trim()}
          data-testid="button-add-filter"
        >
          <Plus className="w-4 h-4 mr-2" />
          Add
        </Button>
      </div>
      {filters.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {filters.map((keyword, i) => (
            <Badge key={i} variant="secondary" className="gap-1 pr-1">
              {keyword}
              <Button
                variant="ghost"
                size="icon"
                className="h-4 w-4 ml-1"
                onClick={() => removeKeyword(i)}
                aria-label={`Remove keyword ${keyword}`}
                data-testid={`button-remove-filter-${i}`}
              >
                <X className="w-3 h-3" />
              </Button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No filters set — all events will be imported</p>
      )}
    </FieldStack>
  );
}
