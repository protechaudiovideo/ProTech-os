import { useQuery } from "@tanstack/react-query";
import { Clock, ArrowLeft, LogIn, LogOut, Loader2, CheckCircle, XCircle, AlertCircle } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Card, CardContent } from "@/pages/timeclock-app/components/ui/card";
import { Badge } from "@/pages/timeclock-app/components/ui/badge";
import type { ClockInRequest, ClockOutRequest } from "@shared/schema/timeclock";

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

function getStatusBadge(status: string) {
  switch (status) {
    case "pending":
      return (
        <Badge variant="outline" className="gap-1">
          <AlertCircle className="h-3 w-3" />
          Pending
        </Badge>
      );
    case "approved":
      return (
        <Badge variant="default" className="gap-1 bg-green-600">
          <CheckCircle className="h-3 w-3" />
          Approved
        </Badge>
      );
    case "rejected":
      return (
        <Badge variant="destructive" className="gap-1">
          <XCircle className="h-3 w-3" />
          Rejected
        </Badge>
      );
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export default function MyRequests() {
  const { data: pendingClockIn = [], isLoading: clockInLoading } = useQuery<ClockInRequest[]>({
    queryKey: ["/api/clock-in-requests/pending"],
    refetchInterval: 10000,
  });

  const { data: pendingClockOut = [], isLoading: clockOutLoading } = useQuery<ClockOutRequest[]>({
    queryKey: ["/api/clock-out-requests/pending"],
    refetchInterval: 10000,
  });

  // ProTech OS: recent decisions with the rejection reason (audit A-TCK-24: the Requests page promises the
  // reason is shared with the technician).
  const { data: recent } = useQuery<{ clockIn: ClockInRequest[]; clockOut: ClockOutRequest[] }>({
    queryKey: ["/api/my-requests/recent"],
    refetchInterval: 30000,
  });
  const decided = [
    ...(recent?.clockIn ?? []).map((r) => ({ id: r.id, kind: r.timeEntryId ? "Clock-In Adjustment" : "Clock-In Request", requested: r.requestedClockInTime, status: r.status, reason: r.rejectionReason, reviewedAt: r.reviewedAt })),
    ...(recent?.clockOut ?? []).map((r) => ({ id: r.id, kind: "Clock-Out Request", requested: r.requestedClockOutTime, status: r.status, reason: r.rejectionReason, reviewedAt: r.reviewedAt })),
  ].sort((a, b) => new Date(b.reviewedAt ?? 0).getTime() - new Date(a.reviewedAt ?? 0).getTime());

  const isLoading = clockInLoading || clockOutLoading;
  const hasClockInRequests = pendingClockIn.length > 0;
  const hasClockOutRequests = pendingClockOut.length > 0;
  const totalRequests = pendingClockIn.length + pendingClockOut.length;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="container max-w-2xl mx-auto p-6 space-y-6">
      <div className="flex items-start gap-4">
        <Link href="/">
          <Button variant="ghost" size="icon" data-testid="button-back-home">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        </Link>
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">My Requests</h1>
          <p className="text-muted-foreground mt-1">
            View your pending time change requests
          </p>
        </div>
      </div>

      {totalRequests === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Clock className="h-12 w-12 text-muted-foreground/50 mb-4" />
            <p className="text-lg font-medium text-muted-foreground">No pending requests</p>
            <p className="text-sm text-muted-foreground/70 mt-1">
              You don't have any pending time requests
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {hasClockInRequests && pendingClockIn.map((request) => (
            <Card key={request.id} data-testid={`card-my-clock-in-request-${request.id}`}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                      <LogIn className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <div className="font-semibold">
                        {request.timeEntryId ? "Clock-In Adjustment" : "Clock-In Request"}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        Submitted {formatRelativeTime(request.createdAt)}
                      </div>
                    </div>
                  </div>
                  {getStatusBadge(request.status)}
                </div>

                <div className="flex items-center gap-2 text-sm">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  <span className="font-medium">
                    Requested: {formatDateTime(request.requestedClockInTime)}
                  </span>
                </div>

                {request.notes && (
                  <div className="bg-muted/50 rounded-md p-3 text-sm">
                    <span className="font-medium">Notes:</span> {request.notes}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}

          {pendingClockOut.map((request) => (
            <Card key={request.id} data-testid={`card-my-clock-out-request-${request.id}`}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full bg-orange-500/10 flex items-center justify-center">
                      <LogOut className="h-5 w-5 text-orange-500" />
                    </div>
                    <div>
                      <div className="font-semibold">Clock-Out Request</div>
                      <div className="text-sm text-muted-foreground">
                        Submitted {formatRelativeTime(request.createdAt)}
                      </div>
                    </div>
                  </div>
                  {getStatusBadge(request.status)}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    <span className="font-medium">
                      Requested: {formatDateTime(request.requestedClockOutTime)}
                    </span>
                  </div>
                  {request.originalClockOutTime && (
                    <div className="text-muted-foreground">
                      Original: {formatDateTime(request.originalClockOutTime)}
                    </div>
                  )}
                </div>

                {request.notes && (
                  <div className="bg-muted/50 rounded-md p-3 text-sm">
                    <span className="font-medium">Notes:</span> {request.notes}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {decided.length > 0 && (
        <div className="space-y-3" data-testid="section-recent-decisions">
          <h2 className="text-lg font-semibold">Recent decisions</h2>
          {decided.map((r) => (
            <Card key={r.id} data-testid={`card-my-decided-request-${r.id}`}>
              <CardContent className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="font-semibold">{r.kind}</div>
                    <div className="text-sm text-muted-foreground">Requested: {formatDateTime(r.requested)}</div>
                  </div>
                  {getStatusBadge(r.status)}
                </div>
                {r.status === "rejected" && r.reason && (
                  <div className="bg-muted/50 rounded-md p-3 text-sm" data-testid={`text-rejection-reason-${r.id}`}>
                    <span className="font-medium">Reason:</span> {r.reason}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
