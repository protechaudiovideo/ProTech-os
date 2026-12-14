import { useQuery } from "@tanstack/react-query";
import { Clock, ArrowLeft, LogIn, LogOut, Loader2, CheckCircle, XCircle, AlertCircle } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-chrome";
import { SectionLabel } from "@/pages/timeclock-app/components/location-choices";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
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
        <Badge variant="outline" className="shrink-0 gap-1 border-0 bg-warn-soft text-warn">
          <AlertCircle className="h-3 w-3" />
          Pending
        </Badge>
      );
    case "approved":
      return (
        <Badge variant="outline" className="shrink-0 gap-1 border-0 bg-ok-soft text-ok">
          <CheckCircle className="h-3 w-3" />
          Approved
        </Badge>
      );
    case "rejected":
      return (
        <Badge variant="outline" className="shrink-0 gap-1 border-0 bg-danger-soft text-danger">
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
    <div className="container max-w-2xl mx-auto px-4 pt-3 md:p-6 space-y-4">
      {/* D-48 clean-up: a back button beside the shared page title, then grouped lists instead of a card per request. */}
      <div className="flex items-start gap-1">
        <Link href="/">
          <Button variant="ghost" size="icon" className="-ml-2 mt-0.5 h-9 w-9 text-brand" aria-label="Back to Clock in" data-testid="button-back-home">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <PageHeader className="mb-0 min-w-0" title="My Requests" description="View your pending time change requests" />
      </div>

      {totalRequests === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-line bg-surface py-8 text-center">
          <Clock className="mb-2 h-5 w-5 text-ink-muted/60" />
          <p className="text-[15px] font-medium text-ink-muted">No pending requests</p>
          <p className="mt-0.5 text-[13px] text-ink-muted/80">
            You don't have any pending time requests
          </p>
        </div>
      ) : (
        <section>
          <SectionLabel className="px-1">Pending</SectionLabel>
          <div className="overflow-hidden rounded-xl border border-line bg-surface">
          {hasClockInRequests && pendingClockIn.map((request) => (
            <div key={request.id} className="space-y-1 border-b border-line px-3 py-2.5 last:border-b-0" data-testid={`card-my-clock-in-request-${request.id}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold leading-5 text-ink">
                  <LogIn className="h-3.5 w-3.5 shrink-0 text-brand" />
                  {request.timeEntryId ? "Clock-In Adjustment" : "Clock-In Request"}
                </div>
                {getStatusBadge(request.status)}
              </div>
              <div className="text-[13px] leading-[18px] text-ink">
                Requested: {formatDateTime(request.requestedClockInTime)}
              </div>
              <div className="text-[12px] leading-4 text-ink-muted">
                Submitted {formatRelativeTime(request.createdAt)}
              </div>
              {request.notes && (
                <div className="text-[12px] leading-4 text-ink-muted">
                  <span className="font-medium text-ink">Notes:</span> {request.notes}
                </div>
              )}
            </div>
          ))}

          {pendingClockOut.map((request) => (
            <div key={request.id} className="space-y-1 border-b border-line px-3 py-2.5 last:border-b-0" data-testid={`card-my-clock-out-request-${request.id}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold leading-5 text-ink">
                  <LogOut className="h-3.5 w-3.5 shrink-0 text-warn" />
                  Clock-Out Request
                </div>
                {getStatusBadge(request.status)}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-[13px] leading-[18px]">
                <span className="text-ink">Requested: {formatDateTime(request.requestedClockOutTime)}</span>
                {request.originalClockOutTime && (
                  <span className="text-ink-muted">Original: {formatDateTime(request.originalClockOutTime)}</span>
                )}
              </div>
              <div className="text-[12px] leading-4 text-ink-muted">
                Submitted {formatRelativeTime(request.createdAt)}
              </div>
              {request.notes && (
                <div className="text-[12px] leading-4 text-ink-muted">
                  <span className="font-medium text-ink">Notes:</span> {request.notes}
                </div>
              )}
            </div>
          ))}
          </div>
        </section>
      )}

      {decided.length > 0 && (
        <section data-testid="section-recent-decisions">
          <h2 className="mb-1.5 px-1 text-[12px] font-medium leading-4 text-ink-muted">Recent decisions</h2>
          <div className="overflow-hidden rounded-xl border border-line bg-surface">
          {decided.map((r) => (
            <div key={r.id} className="space-y-1 border-b border-line px-3 py-2.5 last:border-b-0" data-testid={`card-my-decided-request-${r.id}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold leading-5 text-ink">{r.kind}</div>
                  <div className="text-[13px] leading-[18px] text-ink-muted">Requested: {formatDateTime(r.requested)}</div>
                </div>
                {getStatusBadge(r.status)}
              </div>
              {r.status === "rejected" && r.reason && (
                <div className="text-[12px] leading-4 text-ink-muted" data-testid={`text-rejection-reason-${r.id}`}>
                  <span className="font-medium text-ink">Reason:</span> {r.reason}
                </div>
              )}
            </div>
          ))}
          </div>
        </section>
      )}
    </div>
  );
}
