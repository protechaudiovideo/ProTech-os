import { useQuery, useMutation } from "@tanstack/react-query";
import { Check, X, Clock, MapPin, User, Building2, Laptop, HardHat, Wrench, Users, Car, Loader2, LogOut, LogIn, ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import { FloatingNav } from "@/pages/timeclock-app/components/floating-nav";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Badge } from "@/pages/timeclock-app/components/ui/badge";
import { Textarea } from "@/pages/timeclock-app/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/pages/timeclock-app/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/pages/timeclock-app/components/ui/tabs";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";
import { type ClockInRequestWithUser, type ClockOutRequestWithDetails, type LocationType } from "@shared/schema/timeclock";
import { useState } from "react";

const locationIcons: Record<LocationType, typeof Building2> = {
  warehouse: Building2,
  remote: Laptop,
  "on-site": HardHat,
  "service-call": Wrench,
  consultation: Users,
  drive: Car,
};

const locationLabels: Record<LocationType, string> = {
  warehouse: "Warehouse",
  remote: "Remote",
  "on-site": "On-Site",
  "service-call": "Service Call",
  consultation: "Consultation",
  drive: "Drive Time",
};

function formatDateTime(date: Date | string) {
  const d = new Date(date);
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatRelativeTime(date: Date | string) {
  const now = new Date();
  const d = new Date(date);
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${diffDays}d ago`;
}

export default function AdminRequests() {
  const { toast } = useToast();
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [selectedRequestType, setSelectedRequestType] = useState<"clock-in" | "clock-out">("clock-in");
  const [rejectionReason, setRejectionReason] = useState("");

  const { data: clockInRequests = [], isLoading: clockInLoading } = useQuery<ClockInRequestWithUser[]>({
    queryKey: ["/api/admin/clock-in-requests"],
    refetchInterval: 30000,
  });

  const { data: clockOutRequests = [], isLoading: clockOutLoading } = useQuery<ClockOutRequestWithDetails[]>({
    queryKey: ["/api/admin/clock-out-requests"],
    refetchInterval: 30000,
  });

  const isLoading = clockInLoading || clockOutLoading;
  const totalPending = clockInRequests.length + clockOutRequests.length;

  const approveClockInMutation = useMutation({
    mutationFn: async (requestId: string) => {
      const res = await apiRequest("POST", `/api/admin/clock-in-requests/${requestId}/approve`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to approve request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/clock-in-requests"] });
      toast({
        title: "Request approved",
        description: "The technician has been clocked in.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Approval failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const approveClockOutMutation = useMutation({
    mutationFn: async (requestId: string) => {
      const res = await apiRequest("POST", `/api/admin/clock-out-requests/${requestId}/approve`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to approve request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/clock-out-requests"] });
      toast({
        title: "Request approved",
        description: "The clock-out time has been updated.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Approval failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const rejectClockInMutation = useMutation({
    mutationFn: async ({ requestId, reason }: { requestId: string; reason: string }) => {
      const res = await apiRequest("POST", `/api/admin/clock-in-requests/${requestId}/reject`, { reason });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to reject request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/clock-in-requests"] });
      setRejectDialogOpen(false);
      setSelectedRequestId(null);
      setRejectionReason("");
      toast({
        title: "Request rejected",
        description: "The technician has been notified.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Rejection failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const rejectClockOutMutation = useMutation({
    mutationFn: async ({ requestId, reason }: { requestId: string; reason: string }) => {
      const res = await apiRequest("POST", `/api/admin/clock-out-requests/${requestId}/reject`, { reason });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Failed to reject request");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/clock-out-requests"] });
      setRejectDialogOpen(false);
      setSelectedRequestId(null);
      setRejectionReason("");
      toast({
        title: "Request rejected",
        description: "The technician has been notified.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Rejection failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleReject = (requestId: string, type: "clock-in" | "clock-out") => {
    setSelectedRequestId(requestId);
    setSelectedRequestType(type);
    setRejectDialogOpen(true);
  };

  const confirmReject = () => {
    if (selectedRequestId) {
      if (selectedRequestType === "clock-in") {
        rejectClockInMutation.mutate({ requestId: selectedRequestId, reason: rejectionReason });
      } else {
        rejectClockOutMutation.mutate({ requestId: selectedRequestId, reason: rejectionReason });
      }
    }
  };

  const isRejectPending = rejectClockInMutation.isPending || rejectClockOutMutation.isPending;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="container max-w-4xl mx-auto p-6 space-y-6">
      <div className="flex items-start gap-4">
        <Link href="/">
          <Button variant="ghost" size="icon" data-testid="button-back-home">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        </Link>
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Time Requests</h1>
          <p className="text-muted-foreground mt-1">
            Review and approve clock-in and clock-out requests from technicians
          </p>
        </div>
      </div>

      <Tabs defaultValue="clock-in" className="w-full">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="clock-in" className="gap-2" data-testid="tab-clock-in-requests">
            <LogIn className="h-4 w-4" />
            Clock-In ({clockInRequests.length})
          </TabsTrigger>
          <TabsTrigger value="clock-out" className="gap-2" data-testid="tab-clock-out-requests">
            <LogOut className="h-4 w-4" />
            Clock-Out ({clockOutRequests.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="clock-in" className="space-y-4 mt-4">
          {clockInRequests.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <Clock className="h-12 w-12 text-muted-foreground/50 mb-4" />
                <p className="text-lg font-medium text-muted-foreground">No pending clock-in requests</p>
                <p className="text-sm text-muted-foreground/70 mt-1">
                  Clock-in requests from technicians will appear here
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {clockInRequests.map((request) => {
                const LocationIcon = locationIcons[request.locationType as LocationType] || Clock;
                return (
                  <Card key={request.id} className="overflow-hidden" data-testid={`card-request-${request.id}`}>
                    <CardContent className="p-0">
                      <div className="flex flex-col sm:flex-row">
                        <div className="flex-1 p-4 space-y-3">
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex items-center gap-3">
                              <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                                <User className="h-5 w-5 text-primary" />
                              </div>
                              <div>
                                <div className="font-semibold">
                                  {request.user?.displayName || request.user?.username || "Unknown User"}
                                </div>
                                <div className="text-sm text-muted-foreground">
                                  Submitted {formatRelativeTime(request.createdAt)}
                                </div>
                              </div>
                            </div>
                            <Badge variant="outline" className="shrink-0">
                              Pending
                            </Badge>
                          </div>

                          {request.requestedClockOutTime && (
                            <Badge variant="secondary" className="w-fit" data-testid={`badge-record-day-${request.id}`}>
                              Record a Day
                            </Badge>
                          )}

                          <div className="flex flex-wrap items-center gap-4 text-sm">
                            <div className="flex items-center gap-2">
                              <Clock className="h-4 w-4 text-muted-foreground" />
                              <span className="font-medium">
                                {request.requestedClockOutTime
                                  ? `${formatDateTime(request.requestedClockInTime)} — ${formatDateTime(request.requestedClockOutTime)}`
                                  : formatDateTime(request.requestedClockInTime)}
                              </span>
                            </div>
                            {request.requestedClockOutTime && request.breakMinutes != null && request.breakMinutes > 0 && (
                              <div className="flex items-center gap-2 text-muted-foreground">
                                <span>{request.breakMinutes} min break</span>
                              </div>
                            )}
                            <div className="flex items-center gap-2">
                              <LocationIcon className="h-4 w-4 text-muted-foreground" />
                              <span>{locationLabels[request.locationType as LocationType]}</span>
                              {request.project && (
                                <span className="text-muted-foreground">
                                  ({request.project.name})
                                </span>
                              )}
                            </div>
                          </div>

                          {request.address && (
                            <div className="flex items-start gap-2 text-sm text-muted-foreground">
                              <MapPin className="h-4 w-4 shrink-0 mt-0.5" />
                              <span className="break-words">{request.address}</span>
                            </div>
                          )}

                          {request.notes && (
                            <div className="bg-muted/50 rounded-md p-3 text-sm">
                              <span className="font-medium">Notes:</span> {request.notes}
                            </div>
                          )}
                        </div>

                        <div className="flex sm:flex-col gap-2 p-4 bg-muted/30 sm:border-l justify-end">
                          <Button
                            size="sm"
                            className="gap-2"
                            onClick={() => approveClockInMutation.mutate(request.id)}
                            disabled={approveClockInMutation.isPending}
                            data-testid={`button-approve-${request.id}`}
                          >
                            {approveClockInMutation.isPending ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Check className="h-4 w-4" />
                            )}
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-2"
                            onClick={() => handleReject(request.id, "clock-in")}
                            disabled={isRejectPending}
                            data-testid={`button-reject-${request.id}`}
                          >
                            <X className="h-4 w-4" />
                            Reject
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="clock-out" className="space-y-4 mt-4">
          {clockOutRequests.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <Clock className="h-12 w-12 text-muted-foreground/50 mb-4" />
                <p className="text-lg font-medium text-muted-foreground">No pending clock-out requests</p>
                <p className="text-sm text-muted-foreground/70 mt-1">
                  Clock-out change requests from technicians will appear here
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {clockOutRequests.map((request) => (
                <Card key={request.id} className="overflow-hidden" data-testid={`card-clock-out-request-${request.id}`}>
                  <CardContent className="p-0">
                    <div className="flex flex-col sm:flex-row">
                      <div className="flex-1 p-4 space-y-3">
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex items-center gap-3">
                            <div className="h-10 w-10 rounded-full bg-orange-500/10 flex items-center justify-center">
                              <User className="h-5 w-5 text-orange-500" />
                            </div>
                            <div>
                              <div className="font-semibold">
                                {request.user?.displayName || request.user?.username || "Unknown User"}
                              </div>
                              <div className="text-sm text-muted-foreground">
                                Submitted {formatRelativeTime(request.createdAt)}
                              </div>
                            </div>
                          </div>
                          <Badge variant="outline" className="shrink-0">
                            Pending
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 text-sm">
                          <div className="flex items-center gap-2">
                            <Clock className="h-4 w-4 text-muted-foreground" />
                            <span className="font-medium">
                              Requested: {formatDateTime(request.requestedClockOutTime)}
                            </span>
                          </div>
                          {request.originalClockOutTime && (
                            <div className="flex items-center gap-2 text-muted-foreground">
                              <span>Original: {formatDateTime(request.originalClockOutTime)}</span>
                            </div>
                          )}
                        </div>

                        {request.address && (
                          <div className="flex items-start gap-2 text-sm text-muted-foreground">
                            <MapPin className="h-4 w-4 shrink-0 mt-0.5" />
                            <span className="break-words">{request.address}</span>
                          </div>
                        )}

                        {request.notes && (
                          <div className="bg-muted/50 rounded-md p-3 text-sm">
                            <span className="font-medium">Notes:</span> {request.notes}
                          </div>
                        )}
                      </div>

                      <div className="flex sm:flex-col gap-2 p-4 bg-muted/30 sm:border-l justify-end">
                        <Button
                          size="sm"
                          className="gap-2"
                          onClick={() => approveClockOutMutation.mutate(request.id)}
                          disabled={approveClockOutMutation.isPending}
                          data-testid={`button-approve-clock-out-${request.id}`}
                        >
                          {approveClockOutMutation.isPending ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Check className="h-4 w-4" />
                          )}
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-2"
                          onClick={() => handleReject(request.id, "clock-out")}
                          disabled={isRejectPending}
                          data-testid={`button-reject-clock-out-${request.id}`}
                        >
                          <X className="h-4 w-4" />
                          Reject
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={rejectDialogOpen} onOpenChange={setRejectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Request</DialogTitle>
            <DialogDescription>
              Provide a reason for rejecting this {selectedRequestType === "clock-in" ? "clock-in" : "clock-out"} request. This will be shared with the technician.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            placeholder="Reason for rejection (optional)"
            value={rejectionReason}
            onChange={(e) => setRejectionReason(e.target.value)}
            className="resize-none"
            rows={3}
            data-testid="input-rejection-reason"
          />
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setRejectDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmReject}
              disabled={isRejectPending}
              data-testid="button-confirm-reject"
            >
              {isRejectPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  Rejecting...
                </>
              ) : (
                "Reject Request"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FloatingNav activeTab="clock-in" isAdmin={true} />
    </div>
  );
}
