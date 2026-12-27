import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { PageHeader } from '@/components/page-chrome';
import { PageTools } from '@/shell/PageTools';
// Auto SMS Dashboard (protech-auto-sms `client/src/pages/dashboard.tsx`), unchanged except: ProTech OS access levels
// hide what a person may not do (Add Event, Refresh and the menu's Send Now / Skip / Delete need "edit"), Refresh
// says when Google Calendar is not connected, and Send Now says when a text was held because ProTech OS texting is off.
import { delivery } from "./lib/delivery";
import type { SettingsView } from "./AutoSmsApp";
import { LoadError } from '@/components/load-error';
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { StatusBadge, type StatusTone } from "@/components/ds/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { statisticRow } from "@/components/ui/collection-styles";
import { Input } from "@/components/ui/input";
import { FieldStack } from "@/components/ui/field-stack";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type LucideIcon,
  CalendarClock,
  Send,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Phone,
  SkipForward,
  RefreshCw,
  User,
  Plus,
  MoreHorizontal,
  Trash2,
  Eye,
  MessageSquare,
} from "lucide-react";
import { apiRequest, queryClient } from "./lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatPhone } from "@shared/autosms/format";
import { appointmentStatus, deliveryLabel, needsReminderCheck, recordedOutcome, SMS_UNCERTAIN, submitted, type SmsOutcome } from "@shared/autosms/delivery";
import type { SmsEvent, SmsMessage as Message } from "@shared/schema";
import { formatDateEST } from "./lib/format-date";
import { useSmsAccess } from "./lib/access";

type CalendarEvent = SmsEvent & { deliveryStatus?: SmsOutcome | null; replyVerified?: boolean };

function maySubmit(event: CalendarEvent) {
  if (!["ready","pending","scheduled"].includes(event.status)) return false;
  return !event.deliveryStatus || (event.status === "scheduled" &&
    (event.deliveryStatus === "held" || event.deliveryStatus === "queued"));
}

const statusConfig: Record<string, { label: string; tone: StatusTone; icon: LucideIcon }> = {
  pending: { label: "Pending", tone: "neutral", icon: Clock },
  ready: { label: "Ready", tone: "info", icon: Send },
  scheduled: { label: "Scheduled", tone: "info", icon: CalendarClock },
  sent: { label: deliveryLabel.sent, tone: "info", icon: Send },
  queued: { label: deliveryLabel.queued, tone: "warn", icon: Clock },
  dry_run: { label: deliveryLabel.dry_run, tone: "neutral", icon: Eye },
  held: { label: deliveryLabel.held, tone: "warn", icon: Clock },
  check_reply: { label: "Check reply", tone: "warn", icon: AlertTriangle },
  unverified: { label: "Check history", tone: "warn", icon: AlertTriangle },
  confirmed: { label: "Confirmed", tone: "ok", icon: CheckCircle2 },
  reschedule_requested: { label: "Reschedule", tone: "danger", icon: RefreshCw },
  missing_phone: { label: "No Phone", tone: "danger", icon: AlertTriangle },
  unknown_type: { label: "Unknown Type", tone: "neutral", icon: AlertTriangle },
  opted_out: { label: "Opted Out", tone: "neutral", icon: Phone },
  skipped: { label: "Skipped", tone: "neutral", icon: SkipForward },
  unknown: { label: "Check delivery", tone: "warn", icon: AlertTriangle },
  sending: { label: "Submitting", tone: "info", icon: Clock },
  failed: { label: "SMS failed", tone: "danger", icon: AlertTriangle },
  delivered: { label: "Delivered", tone: "ok", icon: CheckCircle2 },
  error: { label: "Error", tone: "danger", icon: AlertTriangle },
};

function EventStatus({ status }: { status: string }) {
  const config = statusConfig[status] || statusConfig.pending;
  return (
    <StatusBadge density="compact" tone={config.tone} dot={false} testId={`badge-status-${status}`}>
      <config.icon aria-hidden />
      {config.label}
    </StatusBadge>
  );
}

function EventTypeBadge({ type }: { type: string }) {
  return <StatusBadge density="compact" dot={false}>{type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ')}</StatusBadge>;
}

function StatCard({ title, value, icon: Icon, color, labelColor, active, onClick }: { title: string; value: number | string; icon: any; color: string; labelColor?: string; active?: boolean; onClick?: () => void }) {
  return (
    <Button surface="statistic"
      type="button"
      className={`@container text-center sm:px-3 sm:py-2 sm:text-left ${active ? "bg-brand-soft" : "hover:bg-surface-sunk/60"}`}
      onClick={onClick}
      aria-pressed={active}
      data-testid={`stat-${title.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <p className="text-[15px] font-semibold leading-5 tabular-nums">{value}</p>
      <p className={`flex items-center justify-center sm:justify-start gap-1 whitespace-nowrap text-xs max-sm:text-label leading-4 ${labelColor || "text-muted-foreground"}`}>
        <Icon className={`hidden @[6rem]:block size-3 shrink-0 bg-transparent ${color.replace(/bg-\S+/g, "")}`} />{title}
      </p>
    </Button>
  );
}

function getDisplayTitle(event: CalendarEvent): string {
  const title = event.rawTitle || "";
  const name = event.fullName;
  if (!name || name.length < 2) return title;
  const namePattern = new RegExp(`\\s*[-–—]\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
  const cleaned = title.replace(namePattern, '').trim();
  return cleaned || title;
}

function AddEventForm({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [eventStart, setEventStart] = useState("");

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest("POST", "/api/autosms/events", {
        rawTitle: title,
        rawDescription: description,
        rawLocation: location,
        eventStart: new Date(eventStart).toISOString(),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      toast({ title: "Event created and parsed" });
      onClose();
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  return (
    <LayoutStack>
      <FieldStack>
        <Label htmlFor="sms-event-title">Event Title</Label>
        <Input id="sms-event-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder='e.g., "John Smith - Consultation"'
          data-testid="input-event-title"
        />
      </FieldStack>
      <FieldStack>
        <Label htmlFor="sms-event-description">Description</Label>
        <Textarea id="sms-event-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Phone: (202) 555-0108&#10;Notes: Second floor, back entrance"
          rows={4}
          data-testid="input-event-description"
        />
      </FieldStack>
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldStack>
          <Label htmlFor="sms-event-start">Event Date & Time</Label>
          <Input id="sms-event-start"
            type="datetime-local"
            value={eventStart}
            onChange={(e) => setEventStart(e.target.value)}
            data-testid="input-event-start"
          />
        </FieldStack>
        <FieldStack>
          <Label htmlFor="sms-event-location">Location (optional)</Label>
          <Input id="sms-event-location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="123 Main St"
            data-testid="input-event-location"
          />
        </FieldStack>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          onClick={() => createMutation.mutate()}
          disabled={createMutation.isPending || !title || !eventStart}
          data-testid="button-create-event"
        >
          {createMutation.isPending ? "Creating..." : "Create & Parse"}
        </Button>
      </DialogFooter>
    </LayoutStack>
  );
}

function EventDetail({ event, onDelete }: { event: CalendarEvent; onDelete: () => void }) {
  const { toast } = useToast();
  const { canEdit } = useSmsAccess();
  const { data: messages = [], error: messagesError, refetch: retryMessages } = useQuery<Message[]>({
    queryKey: ["/api/autosms/messages", "event", event.id],
  });

  const deleteMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/autosms/events/${event.id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      toast({ title: "Event removed" });
      onDelete();
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  return (
    <LayoutStack space="section">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-xs text-muted-foreground">Raw Title</p>
          <p className="text-sm font-medium">{event.rawTitle}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Parsed Name</p>
          <p className="text-sm font-medium">{event.fullName || "Not parsed"}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Phone</p>
          <p className="text-sm font-medium">{formatPhone(event.phoneNormalized) || "Missing"}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Event Type</p>
          <p className="text-sm font-medium capitalize">{event.eventType}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Date & Time</p>
          <p className="text-sm font-medium">{formatDateEST(event.eventStart, "PPp")}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Status</p>
          <EventStatus status={appointmentStatus(event)} />
        </div>
      </div>

      {appointmentStatus(event) === "check_reply" && (
        <p className="text-sm text-ink-muted">No verified reply for this visit time. Check the conversation before acting.</p>
      )}
      {appointmentStatus(event) === "unverified" && (
        <p className="text-sm text-ink-muted">This appointment has no matching submission receipt. Check ClickSend before sending again.</p>
      )}
      {event.rawDescription && (
        <div>
          <p className="text-xs text-muted-foreground mb-1">Raw Description</p>
          <div className="bg-muted rounded-md p-3">
            <p className="text-sm whitespace-pre-wrap">{event.rawDescription}</p>
          </div>
        </div>
      )}

      {messagesError ? <LoadError label="event messages" error={messagesError} retry={() => void retryMessages()} /> : messages.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground mb-2">Message History</p>
          <LayoutStack space="related">
            {messages.map((msg) => (
              <div key={msg.id} className="bg-muted rounded-md p-3">
                <LayoutRow className="mb-1">
                  <Badge variant={msg.direction === "outbound" ? "default" : "secondary"}>
                    {msg.direction === "outbound" ? "Outbound" : "Received"}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {formatDateEST(msg.sentAt ?? msg.createdAt, "PPp")}
                  </span>
                  {msg.direction === "outbound" && (
                    <Badge variant={recordedOutcome(msg) === "delivered" ? "default" : msg.status === "failed" ? "destructive" : "secondary"}>
                      {deliveryLabel[recordedOutcome(msg)]}
                    </Badge>
                  )}
                </LayoutRow>
                <p className="text-sm">{msg.body}</p>
                {recordedOutcome(msg) === "unknown" && <p className="mt-1 text-sm">{SMS_UNCERTAIN}</p>}
              </div>
            ))}
          </LayoutStack>
        </div>
      )}

      {canEdit && <div className="pt-2 border-t">
        <Button
          variant="destructive"
          onClick={() => deleteMutation.mutate()}
          disabled={deleteMutation.isPending}
          data-testid="button-delete-event"
        >
          <Trash2 className="w-4 h-4 mr-2" />
          {deleteMutation.isPending ? "Removing..." : "Remove Event"}
        </Button>
      </div>}
    </LayoutStack>
  );
}

export default function Dashboard() {
  const { data: savedSettings, isError: statusError } = useQuery<SettingsView>({ queryKey: ["/api/autosms/settings"] });
  const lastStatus = savedSettings && !statusError ? delivery(savedSettings).status : "Unknown";
  const { toast } = useToast();
  const { canEdit } = useSmsAccess();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [filter, setFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [timeframe, setTimeframe] = useState("upcoming");
  const [activeTile, setActiveTile] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [previewEventId, setPreviewEventId] = useState<string | null>(null);

  const { data: previewData, isLoading: previewLoading, error: previewError, refetch: retryPreview } = useQuery<{
    to: string;
    from: string;
    templateName: string;
    body: string;
  }>({
    queryKey: ["/api/autosms/events", previewEventId, "preview"],
    queryFn: () => apiRequest("GET", `/api/autosms/events/${previewEventId}/preview`).then(r => r.json()),
    enabled: !!previewEventId,
  });

  const { data: events = [], isLoading: eventsLoading, error: eventsError, refetch: retryEvents } = useQuery<CalendarEvent[]>({
    queryKey: ["/api/autosms/events", timeframe],
    queryFn: async () => {
      const response = await apiRequest("GET", `/api/autosms/events?timeframe=${timeframe}`);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error("Invalid event list");
      return rows;
    },
  });

  const { data: stats, error: statsError, refetch: retryStats } = useQuery<{ upcoming: number; sent: number; confirmed: number; notSent: number }>({
    queryKey: ["/api/autosms/stats"],
  });

  const refreshMutation = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/autosms/calendar/sync")).json(),
    onSuccess: (data: { partial?: boolean }) => {
      if (data.partial) toast({
        title: "Calendar sync incomplete",
        description: "Some calendars couldn’t be read. Check the selection in Auto SMS settings and retry.",
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/calendar/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
    },
    onError: (err: Error) => {
      toast({ title: "Sync failed", description: err.message, variant: "destructive" });
    },
  });

  const sendNowMutation = useMutation({
    mutationFn: async (event: CalendarEvent) => {
      const res = await apiRequest("POST", `/api/autosms/events/${event.id}/send-now`, {
        expectedStart:event.eventStart, expectedUpdatedAt:event.updatedAt,
      });
      return res.json();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/messages"] });
    },
    onSuccess: (data) => {
      if (data?.held) {
        toast({ title: "SMS held", description: "The text is saved. Check the current delivery settings." });
      } else if (data?.uncertain || typeof data?.success !== "boolean") {
        toast({ title: "Check SMS delivery", description: SMS_UNCERTAIN, variant: "destructive" });
      } else if (!data.success) {
        toast({ title: "SMS not sent", description: "ClickSend rejected the text. Check Message Logs.", variant: "destructive" });
      } else if (data.dryRun) {
        toast({ title: "SMS logged (dry run)", description: "Global sending is off or in dry run mode." });
      } else {
        toast({ title: "SMS submitted", description: "ClickSend accepted the text. Delivery is unconfirmed." });
      }
    },
    onError: (err: Error & {status?:number}) => {
      if (!err.status || err.status >= 500 || err.status === 408 || err.message === SMS_UNCERTAIN) {
        toast({ title: "Check SMS delivery", description: SMS_UNCERTAIN, variant: "destructive" });
      } else {
        toast({ title: "SMS blocked", description: err.message, variant: "destructive" });
      }
    },
  });

  const skipMutation = useMutation({
    mutationFn: (eventId: string) => apiRequest("POST", `/api/autosms/events/${eventId}/skip`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      toast({ title: "Event skipped" });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (eventId: string) => apiRequest("DELETE", `/api/autosms/events/${eventId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      toast({ title: "Event removed" });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const filtering = !!searchTerm || activeTile !== null || filter !== "all" || statusFilter !== "all";
  const filteredEvents = events
    .filter((e) => {
      if (filter !== "all" && e.eventType !== filter) return false;
      if (statusFilter === "not_sent") {
        if (!needsReminderCheck(e)) return false;
      } else if (statusFilter === "submitted") {
        if (!submitted(e)) return false;
      } else if (statusFilter !== "all" && appointmentStatus(e) !== statusFilter) return false;
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        return (
          e.rawTitle.toLowerCase().includes(term) ||
          e.fullName?.toLowerCase().includes(term) ||
          e.phoneNormalized?.includes(term) ||
          formatPhone(e.phoneNormalized).includes(term)
        );
      }
      return true;
    })
    .sort((a, b) => new Date(a.eventStart).getTime() - new Date(b.eventStart).getTime());

  return (
    <LayoutStack space="section" className="p-4 md:p-6">
      <PageHeader title="Dashboard" testId="text-dashboard-title" />
      <PageTools
        secondaryAction={canEdit && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => refreshMutation.mutate()}
            disabled={refreshMutation.isPending}
            aria-label="Refresh events" iconOnly="below-sm" data-testid="button-refresh"
          >
            <RefreshCw className={`w-4 h-4 sm:mr-1.5 ${refreshMutation.isPending ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">{refreshMutation.isPending ? "Syncing..." : "Refresh"}</span>
          </Button>
        )}
        search={
          <SearchField inToolbar className="flex-1" label="Search events by name or phone" placeholder="Search events"
            data-testid="input-search-events" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
        }
        action={canEdit && (
          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger asChild>
              <Button size="sm" aria-label="Add event" data-testid="button-add-event">
                <Plus className="w-4 h-4 sm:mr-1.5" />
                <span>Add<span className="hidden md:inline"> event</span></span>
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>Add Event Manually</DialogTitle>
              </DialogHeader>
              <AddEventForm onClose={() => setIsAddOpen(false)} />
            </DialogContent>
          </Dialog>
        )}
      />

      {statsError && <LoadError label="message totals" error={statsError} retry={() => void retryStats()} />}
      <div role="group" aria-label="Message totals" className={`${statisticRow} divide-line overflow-hidden bg-surface ring-1 ring-line/70`}>
        <StatCard
          title="Upcoming"
          value={statsError ? "—" : stats?.upcoming ?? "—"}
          icon={CalendarClock}
          color="bg-blue-500/10 text-blue-600 dark:text-blue-400"
          active={activeTile === "upcoming"}
          onClick={() => {
            if (activeTile === "upcoming") {
              setActiveTile(null); setTimeframe("upcoming"); setStatusFilter("all");
            } else {
              setActiveTile("upcoming"); setTimeframe("upcoming"); setStatusFilter("all");
            }
          }}
        />
        <StatCard
          title="Submitted"
          value={statsError ? "—" : stats?.sent ?? "—"}
          icon={Send}
          color="text-brand"
          active={activeTile === "sent"}
          onClick={() => {
            if (activeTile === "sent") {
              setActiveTile(null); setTimeframe("upcoming"); setStatusFilter("all");
            } else {
              setActiveTile("sent"); setTimeframe("all"); setStatusFilter("submitted");
            }
          }}
        />
        <StatCard
          title="Confirmed"
          value={statsError ? "—" : stats?.confirmed ?? "—"}
          icon={CheckCircle2}
          color="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          active={activeTile === "confirmed"}
          onClick={() => {
            if (activeTile === "confirmed") {
              setActiveTile(null); setTimeframe("upcoming"); setStatusFilter("all");
            } else {
              setActiveTile("confirmed"); setTimeframe("all"); setStatusFilter("confirmed");
            }
          }}
        />
        <StatCard
          title="To check"
          value={statsError ? "—" : stats?.notSent ?? "—"}
          icon={AlertTriangle}
          color="bg-amber-500/10 text-amber-600 dark:text-amber-400"
          active={activeTile === "notSent"}
          onClick={() => {
            if (activeTile === "notSent") {
              setActiveTile(null); setTimeframe("upcoming"); setStatusFilter("all");
            } else {
              setActiveTile("notSent"); setTimeframe("past"); setStatusFilter("not_sent");
            }
          }}
        />
      </div>


      <section className="min-w-0">
        <LayoutRow wrap={false} space="group" className="items-end justify-between px-1 pb-1.5">
          <h2 className="text-[13px] font-semibold text-ink-muted">Events</h2>
          <span className="text-[13px] tabular-nums text-ink-muted">{eventsLoading || eventsError ? "—" : filteredEvents.length}</span>
        </LayoutRow>
        <div className="overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          {eventsError ? <LoadError label="events" error={eventsError} retry={() => void retryEvents()} /> : eventsLoading ? (
            <LayoutStack className="p-4">
              {[1, 2, 3].map((i) => (
                <LayoutStack key={i} space="related">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </LayoutStack>
              ))}
            </LayoutStack>
          ) : filteredEvents.length === 0 ? (
            <EmptyState
              title="No events found" density="compact"
              icon={filtering ? undefined : CalendarClock}
              description={filtering ? "Try a different search or event filter." : canEdit
                ? "Add events manually or refresh from the shared calendar."
                : "Upcoming events appear here when added or synced."}
              onClearFilter={filtering ? () => {
                setSearchTerm("");
                setActiveTile(null);
                setTimeframe("upcoming");
                setFilter("all");
                setStatusFilter("all");
              } : undefined}
            />
          ) : (
            <div className="divide-y divide-line">
              {filteredEvents.map((event) => (
                <div
                  key={event.id}
                  className="px-4 py-2.5 hover-elevate space-y-1.5"
                  data-testid={`event-row-${event.id}`}
                >
                  <LayoutRow wrap={false} className="items-center justify-between">
                    <Button surface="row" type="button" className="block min-w-0 flex-1 text-left [overflow-wrap:anywhere]" onClick={() => setSelectedEvent(event)}>
                      <span className="block font-medium text-sm leading-snug" data-testid={`text-event-title-${event.id}`}>
                        {getDisplayTitle(event)}
                      </span>
                      {event.fullName && (
                        <span className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                          <User className="size-3 shrink-0" />
                          {event.fullName}
                        </span>
                      )}
                    </Button>
                    <LayoutRow wrap={false} space="tight">
                      <EventStatus status={appointmentStatus(event)} />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="lg" iconOnly="always" aria-label={`Actions for ${event.rawTitle}`} data-testid={`button-menu-${event.id}`}>
                            <MoreHorizontal className="w-4 h-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => setSelectedEvent(event)} data-testid={`menu-view-${event.id}`}>
                            <Eye className="w-4 h-4 mr-2" />
                            View Details
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setPreviewEventId(event.id)} data-testid={`menu-preview-${event.id}`}>
                            <MessageSquare className="w-4 h-4 mr-2" />
                            Preview Message
                          </DropdownMenuItem>
                          {canEdit && maySubmit(event) && (
                            <DropdownMenuItem
                              disabled={sendNowMutation.isPending}
                              onClick={() => sendNowMutation.mutate(event)}
                              data-testid={`menu-send-${event.id}`}
                            >
                              <Send className="w-4 h-4 mr-2" />
                              Send now <span className="ml-2 text-xs text-muted-foreground">Last status · {lastStatus}</span>
                            </DropdownMenuItem>
                          )}
                          {canEdit && event.status !== "sent" && event.status !== "skipped" && (
                            <DropdownMenuItem
                              onClick={() => skipMutation.mutate(event.id)}
                              data-testid={`menu-skip-${event.id}`}
                            >
                              <SkipForward className="w-4 h-4 mr-2" />
                              Skip
                            </DropdownMenuItem>
                          )}
                          {canEdit && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                tone="destructive"
                                onClick={() => deleteMutation.mutate(event.id)}
                                data-testid={`menu-delete-${event.id}`}
                              >
                                <Trash2 className="w-4 h-4 mr-2" />
                                Delete
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </LayoutRow>
                  </LayoutRow>

                  <div className="flex items-center text-xs text-muted-foreground">
                    <LayoutRow className="flex-1">
                      <span className="flex items-center gap-1">
                        <CalendarClock className="w-3 h-3" />
                        {formatDateEST(event.eventStart, "MMM d, h:mm a")}
                      </span>
                      {event.phoneNormalized && (
                        <span className="flex items-center gap-1">
                          <Phone className="w-3 h-3" />
                          {formatPhone(event.phoneNormalized)}
                        </span>
                      )}
                      {!event.phoneNormalized && (
                        <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="w-3 h-3" />
                          No phone
                        </span>
                      )}
                    </LayoutRow>
                    <LayoutRow wrap={false} space="tight" className="shrink-0">
                      <EventTypeBadge type={event.eventType} />
                      <div className="w-9" />
                    </LayoutRow>
                  </div>
                  {event.deliveryStatus === "unknown" && <p className="text-[13px] text-muted-foreground">{SMS_UNCERTAIN}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <Dialog open={!!selectedEvent} onOpenChange={() => setSelectedEvent(null)}>
        <DialogContent className="max-w-lg max-h-[80dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Event Detail</DialogTitle>
          </DialogHeader>
          {selectedEvent && <EventDetail event={selectedEvent} onDelete={() => setSelectedEvent(null)} />}
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewEventId} onOpenChange={() => setPreviewEventId(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Message Preview</DialogTitle>
          </DialogHeader>
          {previewError ? <LoadError label="the message preview" error={previewError} retry={() => void retryPreview()} /> : previewLoading ? (
            <LayoutStack>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-20 w-full" />
            </LayoutStack>
          ) : previewData?.body ? (
            <LayoutStack space="section" data-testid="preview-message-content">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">To</p>
                  <p className="font-medium">{formatPhone(previewData.to)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">From</p>
                  <p className="font-medium">{formatPhone(previewData.from)}</p>
                </div>
                <div className="col-span-2">
                  <p className="text-xs text-muted-foreground">Template</p>
                  <p className="font-medium">{previewData.templateName}</p>
                </div>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">Message</p>
                <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap" data-testid="text-preview-body">
                  {previewData.body}
                </div>
              </div>
            </LayoutStack>
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="text-preview-error">
              {previewData?.body || "No matching template found for this event type."}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </LayoutStack>
  );
}
