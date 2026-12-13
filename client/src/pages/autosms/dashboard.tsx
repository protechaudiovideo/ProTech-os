// Auto SMS Dashboard (protech-auto-sms `client/src/pages/dashboard.tsx`), unchanged except: ProTech OS access levels
// hide what a person may not do (Add Event, Refresh and the menu's Send Now / Skip / Delete need "edit"), Refresh
// says when Google Calendar is not connected, and Send Now says when a text was held because ProTech OS texting is off.
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import {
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
  Search,
  MoreVertical,
  Trash2,
  Eye,
  MessageSquare,
} from "lucide-react";
import { apiRequest, queryClient } from "./lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatPhone } from "@shared/autosms/format";
import type { SmsEvent as CalendarEvent, SmsMessage as Message } from "@shared/schema";
import { formatDateEST } from "./lib/format-date";
import { useSmsAccess } from "./lib/access";

const statusConfig: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline"; icon: any; className?: string }> = {
  pending: { label: "Pending", variant: "secondary", icon: Clock },
  ready: { label: "Ready", variant: "default", icon: Send },
  scheduled: { label: "Scheduled", variant: "outline", icon: CalendarClock },
  sent: { label: "Sent", variant: "default", icon: CheckCircle2 },
  confirmed: { label: "Confirmed", variant: "default", icon: CheckCircle2, className: "bg-green-600 hover:bg-green-700 text-white border-green-600" },
  reschedule_requested: { label: "Reschedule", variant: "destructive", icon: RefreshCw },
  missing_phone: { label: "No Phone", variant: "destructive", icon: AlertTriangle },
  unknown_type: { label: "Unknown Type", variant: "secondary", icon: AlertTriangle },
  opted_out: { label: "Opted Out", variant: "secondary", icon: Phone },
  skipped: { label: "Skipped", variant: "secondary", icon: SkipForward },
  error: { label: "Error", variant: "destructive", icon: AlertTriangle },
};

function StatusBadge({ status }: { status: string }) {
  const config = statusConfig[status] || statusConfig.pending;
  return (
    <Badge variant={config.variant} className={config.className} data-testid={`badge-status-${status}`}>
      <config.icon className="w-3 h-3 mr-1" />
      {config.label}
    </Badge>
  );
}

function EventTypeBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    consultation: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
    meeting: "bg-purple-500/10 text-purple-700 dark:text-purple-300",
    project: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
    service_call: "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
    unknown: "bg-muted text-muted-foreground",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium ${colors[type] || colors.unknown}`}>
      {type.charAt(0).toUpperCase() + type.slice(1)}
    </span>
  );
}

function StatCard({ title, value, icon: Icon, color, labelColor, active, onClick }: { title: string; value: number; icon: any; color: string; labelColor?: string; active?: boolean; onClick?: () => void }) {
  return (
    <Card
      className={`cursor-pointer transition-all ${active ? "ring-2 ring-primary" : "hover:bg-muted/50"}`}
      onClick={onClick}
      data-testid={`stat-${title.toLowerCase().replace(/\s+/g, "-")}`}
    >
      <CardContent className="px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className={`p-1.5 rounded-md flex items-center justify-center ${color}`}>
              <Icon className="w-3.5 h-3.5" />
            </div>
            <p className={`text-xs leading-tight truncate ${labelColor || "text-muted-foreground"}`}>{title}</p>
          </div>
          <p className="text-lg font-bold leading-tight">{value}</p>
        </div>
      </CardContent>
    </Card>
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
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>Event Title</Label>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder='e.g., "John Smith - Consultation"'
          data-testid="input-event-title"
        />
      </div>
      <div className="space-y-2">
        <Label>Description</Label>
        <Textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Phone: PHONE_PLACEHOLDER&#10;Notes: Second floor, back entrance"
          rows={4}
          data-testid="input-event-description"
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Event Date & Time</Label>
          <Input
            type="datetime-local"
            value={eventStart}
            onChange={(e) => setEventStart(e.target.value)}
            data-testid="input-event-start"
          />
        </div>
        <div className="space-y-2">
          <Label>Location (optional)</Label>
          <Input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="123 Main St"
            data-testid="input-event-location"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          onClick={() => createMutation.mutate()}
          disabled={createMutation.isPending || !title || !eventStart}
          data-testid="button-create-event"
        >
          {createMutation.isPending ? "Creating..." : "Create & Parse"}
        </Button>
      </div>
    </div>
  );
}

function EventDetail({ event, onDelete }: { event: CalendarEvent; onDelete: () => void }) {
  const { toast } = useToast();
  const { canEdit } = useSmsAccess();
  const { data: messages = [] } = useQuery<Message[]>({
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
    <div className="space-y-4">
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
          <p className="text-sm font-medium capitalize">{event.status.replace(/_/g, " ")}</p>
        </div>
      </div>

      {event.rawDescription && (
        <div>
          <p className="text-xs text-muted-foreground mb-1">Raw Description</p>
          <div className="bg-muted rounded-md p-3">
            <p className="text-sm whitespace-pre-wrap">{event.rawDescription}</p>
          </div>
        </div>
      )}

      {messages.length > 0 && (
        <div>
          <p className="text-xs text-muted-foreground mb-2">Message History</p>
          <div className="space-y-2">
            {messages.map((msg) => (
              <div key={msg.id} className="bg-muted rounded-md p-3">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <Badge variant={msg.direction === "outbound" ? "default" : "secondary"} className="text-xs">
                    {msg.direction === "outbound" ? "Sent" : "Received"}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {msg.sentAt ? formatDateEST(msg.sentAt, "PPp") : "Queued"}
                  </span>
                  <Badge variant={msg.status === "sent" || msg.status === "delivered" ? "default" : msg.status === "failed" ? "destructive" : "secondary"} className="text-xs">
                    {msg.status}
                  </Badge>
                </div>
                <p className="text-sm">{msg.body}</p>
              </div>
            ))}
          </div>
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
    </div>
  );
}

export default function Dashboard() {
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

  const { data: previewData, isLoading: previewLoading } = useQuery<{
    to: string;
    from: string;
    templateName: string;
    body: string;
  }>({
    queryKey: ["/api/autosms/events", previewEventId, "preview"],
    queryFn: () => fetch(`/api/autosms/events/${previewEventId}/preview`).then(r => r.json()),
    enabled: !!previewEventId,
  });

  const { data: events = [], isLoading: eventsLoading } = useQuery<CalendarEvent[]>({
    queryKey: ["/api/autosms/events", timeframe],
    queryFn: () => fetch(`/api/autosms/events?timeframe=${timeframe}`).then(r => r.json()),
  });

  const { data: stats } = useQuery<any>({
    queryKey: ["/api/autosms/stats"],
  });

  const refreshMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/autosms/calendar/sync"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
    },
    onError: (err: Error) => {
      toast({ title: "Sync failed", description: err.message, variant: "destructive" });
    },
  });

  const sendNowMutation = useMutation({
    mutationFn: async (eventId: string) => {
      const res = await apiRequest("POST", `/api/autosms/events/${eventId}/send-now`);
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/events"] });
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/stats"] });
      if (data.held) {
        toast({ title: "SMS held", description: data.error });
      } else if (data.dryRun) {
        toast({ title: "SMS logged (dry run)", description: "Global sending is off or in dry run mode." });
      } else {
        toast({ title: "SMS sent successfully!" });
      }
    },
    onError: (err: Error) => {
      toast({ title: "Failed to send SMS", description: err.message, variant: "destructive" });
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

  const filteredEvents = events
    .filter((e) => {
      if (filter !== "all" && e.eventType !== filter) return false;
      if (statusFilter === "not_sent") {
        if (["sent", "confirmed", "skipped"].includes(e.status)) return false;
      } else if (statusFilter === "sent_or_confirmed") {
        if (!["sent", "confirmed"].includes(e.status)) return false;
      } else if (statusFilter !== "all" && e.status !== statusFilter) return false;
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
    <div className="p-4 md:p-6 space-y-4 md:space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-dashboard-title">Dashboard</h1>
          <p className="text-xs md:text-sm text-muted-foreground mt-0.5">Events & SMS activity</p>
        </div>
        {canEdit && <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => refreshMutation.mutate()}
            disabled={refreshMutation.isPending}
            data-testid="button-refresh"
          >
            <RefreshCw className={`w-4 h-4 sm:mr-1.5 ${refreshMutation.isPending ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">{refreshMutation.isPending ? "Syncing..." : "Refresh"}</span>
          </Button>
          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger asChild>
              <Button size="sm" data-testid="button-add-event">
                <Plus className="w-4 h-4 sm:mr-1.5" />
                <span className="hidden sm:inline">Add Event</span>
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>Add Event Manually</DialogTitle>
              </DialogHeader>
              <AddEventForm onClose={() => setIsAddOpen(false)} />
            </DialogContent>
          </Dialog>
        </div>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 md:gap-4">
        <StatCard
          title="Upcoming"
          value={stats?.upcoming || 0}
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
          title="Sent"
          value={stats?.sent || 0}
          icon={Send}
          color="bg-green-500/10 text-green-600 dark:text-green-400"
          labelColor="text-green-600 dark:text-green-400"
          active={activeTile === "sent"}
          onClick={() => {
            if (activeTile === "sent") {
              setActiveTile(null); setTimeframe("upcoming"); setStatusFilter("all");
            } else {
              setActiveTile("sent"); setTimeframe("all"); setStatusFilter("sent_or_confirmed");
            }
          }}
        />
        <StatCard
          title="Confirmed"
          value={stats?.confirmed || 0}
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
          title="Not Sent"
          value={stats?.notSent || 0}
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

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          placeholder="Search name or phone..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="pl-9"
          data-testid="input-search-events"
        />
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 px-4 py-3 md:px-6 md:py-4">
          <CardTitle className="text-base md:text-lg">Events</CardTitle>
          <Badge variant="outline">{filteredEvents.length}</Badge>
        </CardHeader>
        <CardContent className="p-0">
          {eventsLoading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="p-8 md:p-12 text-center">
              <CalendarClock className="w-10 h-10 mx-auto text-muted-foreground/50 mb-2" />
              <p className="text-muted-foreground font-medium text-sm">No events found</p>
              <p className="text-xs text-muted-foreground mt-1">Add events manually or connect your Google Calendar</p>
            </div>
          ) : (
            <div className="divide-y">
              {filteredEvents.map((event) => (
                <div
                  key={event.id}
                  className="p-3 md:p-4 hover-elevate space-y-2"
                  data-testid={`event-row-${event.id}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setSelectedEvent(event)}>
                      <p className="font-medium text-sm leading-snug" data-testid={`text-event-title-${event.id}`}>
                        {getDisplayTitle(event)}
                      </p>
                      {event.fullName && (
                        <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                          <User className="w-3 h-3" />
                          {event.fullName}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <StatusBadge status={event.status} />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" data-testid={`button-menu-${event.id}`}>
                            <MoreVertical className="w-4 h-4" />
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
                          {canEdit && (event.status === "ready" || event.status === "pending" || event.status === "scheduled") && (
                            <DropdownMenuItem
                              onClick={() => sendNowMutation.mutate(event.id)}
                              data-testid={`menu-send-${event.id}`}
                            >
                              <Send className="w-4 h-4 mr-2" />
                              Send Now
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
                          {canEdit && <DropdownMenuItem
                            className="text-destructive"
                            onClick={() => deleteMutation.mutate(event.id)}
                            data-testid={`menu-delete-${event.id}`}
                          >
                            <Trash2 className="w-4 h-4 mr-2" />
                            Delete
                          </DropdownMenuItem>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>

                  <div className="flex items-center text-xs text-muted-foreground">
                    <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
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
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <EventTypeBadge type={event.eventType} />
                      <div className="w-8" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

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
          {previewLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : previewData?.body ? (
            <div className="space-y-4" data-testid="preview-message-content">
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
            </div>
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="text-preview-error">
              {previewData?.body || "No matching template found for this event type."}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
