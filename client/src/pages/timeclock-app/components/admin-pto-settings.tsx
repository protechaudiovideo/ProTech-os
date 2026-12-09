import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calendar } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/pages/timeclock-app/components/ui/card";
import { Button } from "@/pages/timeclock-app/components/ui/button";
import { Badge } from "@/pages/timeclock-app/components/ui/badge";
import { Input } from "@/pages/timeclock-app/components/ui/input";
import { Label } from "@/pages/timeclock-app/components/ui/label";
import { Textarea } from "@/pages/timeclock-app/components/ui/textarea";
import { Skeleton } from "@/pages/timeclock-app/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/pages/timeclock-app/components/ui/dialog";
import { PtoBalanceSummary, PtoYearSelect } from "@/pages/timeclock-app/components/pto-card";
import { easternToday, leaveLabel, ptoDate, ptoHours, usePto, usePtoAllowance, useRecordLeave, useReviewPto, type LeaveType, type PtoBalance, type PtoRequest } from "@/pages/timeclock-app/hooks/use-pto";
import { isSubcontractor, workerName, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { useToast } from "@/pages/timeclock-app/hooks/use-toast";

type Employee = WorkerIdentity & { id: string; isActive?: boolean | null };
type ReviewStatus = "approved" | "rejected" | "cancelled";

/** Shared by Settings and the scoped employee Leave action in Users. */
export function AdminPtoSettings({ userId }: { userId?: string }) {
  const { toast } = useToast();
  const [year, setYear] = useState(Number(easternToday().slice(0, 4)));
  const [editing, setEditing] = useState<{ balance: PtoBalance; leaveType: LeaveType } | null>(null);
  const [hours, setHours] = useState("");
  const [review, setReview] = useState<{ request: PtoRequest; status: ReviewStatus } | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [recordFor, setRecordFor] = useState<Employee | null>(null);
  const [leaveType, setLeaveType] = useState<LeaveType>("pto");
  const [date, setDate] = useState(easternToday());
  const [recordHours, setRecordHours] = useState("");
  const [notes, setNotes] = useState("");
  const [validationError, setValidationError] = useState("");
  const query = usePto(year);
  const employeesQuery = useQuery<Employee[]>({ queryKey: ["/api/admin/users"] });
  const allowance = usePtoAllowance();
  const update = useReviewPto();
  const record = useRecordLeave();
  const dateYear = Number(date.slice(0, 4)) || year;
  const dateQuery = usePto(dateYear);
  const employees = (employeesQuery.data ?? []).filter(u => !isSubcontractor(u) && (!userId || u.id === userId));
  const employeeIds = new Set(employees.map(u => u.id));
  const requests = [...(query.data?.requests ?? [])].filter(r => employeeIds.has(r.userId)).sort((a, b) =>
    Number(b.status === "pending") - Number(a.status === "pending") || b.date.localeCompare(a.date));
  const pending = requests.filter(r => r.status === "pending");
  const findBalance = (id: string, type: LeaveType): PtoBalance => (
    (type === "pto" ? query.data?.balances : query.data?.sickBalances)?.find(b => b.userId === id) ?? {
      userId: id, displayName: workerName(employees.find(e => e.id === id)),
      allowedMinutes: 0, approvedMinutes: 0, pendingMinutes: 0, remainingMinutes: 0,
    }
  );
  const recordBalance = (leaveType === "pto" ? dateQuery.data?.balances : dateQuery.data?.sickBalances)?.find(b => b.userId === recordFor?.id);
  const openRecord = (employee: Employee) => {
    record.reset(); setRecordFor(employee); setLeaveType("pto"); setDate(`${year}${easternToday().slice(4)}`);
    setRecordHours(""); setNotes(""); setValidationError("");
  };
  const reviewTitle = review?.status === "approved" ? "Approve leave" : review?.status === "rejected" ? "Reject request" : "Cancel leave record";

  return (
    <Card data-testid="card-admin-pto">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Calendar className="h-5 w-5" />Paid leave</CardTitle>
        <CardDescription>Separate PTO and sick allowances. Both are paid at straight time, not worked hours or overtime. Administrator changes only.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <PtoYearSelect year={year} onChange={setYear} />
        {query.isLoading || employeesQuery.isLoading ? <div className="space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-28 w-full" /></div> : query.isError || employeesQuery.isError ? (
          <div role="alert" className="space-y-2"><p className="text-sm text-destructive">{query.error?.message || employeesQuery.error?.message}</p><Button variant="outline" onClick={() => { query.refetch(); employeesQuery.refetch(); }}>Retry paid leave</Button></div>
        ) : (
          <>
            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Annual allowances · {year}</h3>
              <p className="text-xs text-muted-foreground">Calendar year in Eastern Time. Default zero; no rollover. Pending requests reserve hours. Display convention: 8 hours = 1 day. Always record the actual hours taken.</p>
              {employees.length === 0 && <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">No eligible employees available.</div>}
              <div className="space-y-3">
                {employees.map(employee => (
                  <section key={employee.id} className="rounded-md border p-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h4 className="min-w-0 break-words text-sm font-medium">{workerName(employee)}{employee.isActive === false ? " · Archived" : ""}</h4>
                      <Button variant="outline" size="sm" disabled={employee.isActive === false} title={employee.isActive === false ? "Reactivate this employee before recording leave." : undefined} data-testid={`button-record-leave-${employee.id}`} onClick={() => openRecord(employee)}>Record leave</Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(["pto", "sick"] as const).map(type => {
                        const balance = findBalance(employee.id, type);
                        return (
                          <div key={type} className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <h5 className="text-sm font-medium">{leaveLabel(type)}</h5>
                              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" aria-label={`Set ${leaveLabel(type)} allowance for ${workerName(employee)}`}
                                data-testid={`button-${type}-allowance-${employee.id}`} onClick={() => {
                                  allowance.reset(); setEditing({ balance, leaveType: type }); setHours(String(balance.allowedMinutes / 60));
                                }}>Set allowance</Button>
                            </div>
                            <PtoBalanceSummary balance={balance} />
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Awaiting review ({pending.length})</h3><Button size="sm" variant="ghost" onClick={() => setShowHistory(!showHistory)}>{showHistory ? "Show pending only" : "History & corrections"}</Button></div>
              {(showHistory ? requests : pending).length === 0 && <div className="rounded-md border border-dashed p-4"><p className="text-sm font-medium">{showHistory ? "No leave records" : "All caught up"}</p><p className="text-xs text-muted-foreground mt-1">{showHistory ? `No leave recorded for ${year}.` : "No pending requests. Open history to view or correct recorded leave."}</p></div>}
              {(showHistory ? requests : pending).map(request => (
                <div key={request.id} className="rounded-md border p-3 space-y-2" data-testid={`admin-pto-request-${request.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="text-sm"><p className="font-medium">{workerName(employees.find(e => e.id === request.userId))}</p><p className="text-muted-foreground">{leaveLabel(request.leaveType)} · {ptoDate(request.date)} · {ptoHours(request.minutes)} hrs</p></div>
                    <Badge variant={request.status === "approved" ? "default" : "secondary"} className="capitalize">{request.status}</Badge>
                  </div>
                  {request.sourceEventId && <p className="text-xs text-muted-foreground">Recorded from an approved calendar event</p>}
                  {request.notes && <p className="text-sm break-words">{request.notes}</p>}
                  {request.reviewNote && <p className="text-xs text-muted-foreground break-words">Review: {request.reviewNote}</p>}
                  {(request.status === "pending" || request.status === "approved") && <div className="flex flex-wrap gap-2">
                    {(request.status === "pending" ? ["approved", "rejected", "cancelled"] as const : ["cancelled"] as const).map(status => (
                      <Button key={status} size="sm" variant={status === "approved" ? "default" : "outline"}
                        data-testid={`button-${status === "approved" ? "approve" : status === "rejected" ? "reject" : "cancel"}-pto-${request.id}`}
                        onClick={() => { update.reset(); setReviewNote(""); setReview({ request, status }); }}>{status === "approved" ? "Approve" : status === "rejected" ? "Reject" : "Cancel record"}</Button>
                    ))}
                  </div>}
                </div>
              ))}
            </section>
          </>
        )}
      </CardContent>
      <Dialog open={!!editing} onOpenChange={open => { if (!open && !allowance.isPending) setEditing(null); }}>
        <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader><DialogTitle>Annual {leaveLabel(editing?.leaveType)} allowance</DialogTitle><DialogDescription>{editing?.balance.displayName} · {year} (Eastern Time)</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={e => {
            e.preventDefault();
            if (!editing) return;
            allowance.mutate({ userId: editing.balance.userId, year, hours: Number(hours), leaveType: editing.leaveType }, {
              onSuccess: () => { setEditing(null); toast({ title: "Leave allowance updated" }); },
            });
          }}>
            <div className="space-y-2"><Label htmlFor="pto-allowance">Annual allowance (hours)</Label><Input id="pto-allowance" type="number" inputMode="decimal" min={editing ? (editing.balance.approvedMinutes + editing.balance.pendingMinutes) / 60 : 0} step="0.25" required value={hours} disabled={allowance.isPending} onChange={e => setHours(e.target.value)} data-testid="input-pto-allowance" /></div>
            <p className="text-xs text-muted-foreground">At least {ptoHours((editing?.balance.approvedMinutes ?? 0) + (editing?.balance.pendingMinutes ?? 0))} hrs are already approved or reserved.</p>
            {allowance.isError && <p role="alert" className="text-sm text-destructive">{allowance.error.message}</p>}
            <div className="flex gap-3"><Button type="button" variant="outline" className="flex-1" disabled={allowance.isPending} onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" className="flex-1" disabled={allowance.isPending} data-testid="button-save-pto-allowance">{allowance.isPending ? "Saving…" : "Save allowance"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!recordFor} onOpenChange={open => { if (!open && !record.isPending) setRecordFor(null); }}>
        <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader><DialogTitle>Record paid leave</DialogTitle><DialogDescription>{workerName(recordFor)} · Saves approved leave and updates unpaid payroll. Check history first to avoid duplicating calendar-recorded leave.</DialogDescription></DialogHeader>
          <form className="min-w-0 space-y-4 [&_input]:max-w-full" onSubmit={e => {
            e.preventDefault();
            const amount = Number(recordHours);
            if (!recordFor || !date || !Number.isFinite(amount) || amount < 0.25 || amount > 24 || !Number.isInteger(amount * 4)) {
              setValidationError("Choose a date and enter 0.25–24 hours in quarter-hour steps."); return;
            }
            setValidationError("");
            record.mutate({ userId: recordFor.id, leaveType, date, hours: amount, ...(notes.trim() ? { notes: notes.trim() } : {}) }, {
              onSuccess: () => { setRecordFor(null); setYear(dateYear); setShowHistory(true); toast({ title: "Paid leave recorded", description: "Balance and unpaid payroll updated." }); },
            });
          }}>
            <fieldset disabled={record.isPending} className="min-w-0 space-y-4">
              <div className="space-y-2"><Label htmlFor="record-leave-type">Leave type</Label><select id="record-leave-type" className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={leaveType} onChange={e => setLeaveType(e.target.value as LeaveType)} data-testid="select-leave-type"><option value="pto">PTO</option><option value="sick">Sick leave</option></select></div>
              <div className="space-y-2"><Label htmlFor="record-leave-date">Date (Eastern Time)</Label><Input id="record-leave-date" type="date" required value={date} onChange={e => setDate(e.target.value)} data-testid="input-leave-date" /></div>
              <div className="space-y-2"><Label htmlFor="record-leave-hours">Actual hours taken</Label><Input id="record-leave-hours" type="number" inputMode="decimal" min="0.25" max="24" step="0.25" required placeholder="Enter hours" value={recordHours} onChange={e => setRecordHours(e.target.value)} data-testid="input-leave-hours" /><p className="text-xs text-muted-foreground">8 hours = 1 day for display only. No default booking duration.</p></div>
              <div className="space-y-2"><p className="text-xs font-medium">{dateYear} · {leaveLabel(leaveType)} balance</p>
                {dateQuery.isLoading ? <Skeleton className="h-24 w-full" /> : dateQuery.isError ? <div role="alert" className="text-sm text-destructive"><p>{dateQuery.error.message}</p><Button type="button" size="sm" variant="outline" onClick={() => dateQuery.refetch()}>Retry balance</Button></div> : <PtoBalanceSummary balance={recordBalance} />}
              </div>
              <div className="space-y-2"><Label htmlFor="record-leave-notes">Notes (optional)</Label><Textarea id="record-leave-notes" value={notes} onChange={e => setNotes(e.target.value)} data-testid="input-leave-notes" /></div>
            </fieldset>
            {(validationError || record.isError) && <p role="alert" className="text-sm text-destructive">{validationError || record.error?.message}</p>}
            <div className="flex gap-3"><Button type="button" variant="outline" className="flex-1" disabled={record.isPending} onClick={() => setRecordFor(null)}>Cancel</Button><Button type="submit" className="flex-1" disabled={record.isPending || dateQuery.isLoading || dateQuery.isError} data-testid="button-save-leave">{record.isPending ? "Recording…" : "Record approved leave"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!review} onOpenChange={open => { if (!open && !update.isPending) setReview(null); }}>
        <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader><DialogTitle>{reviewTitle}</DialogTitle><DialogDescription>{review && `${leaveLabel(review.request.leaveType)} · ${ptoDate(review.request.date)} · ${ptoHours(review.request.minutes)} hrs. ${review.status === "approved" ? "This adds straight-time pay." : review.status === "cancelled" ? "This restores the balance and removes the leave from unpaid payroll. Already-paid leave cannot be cancelled." : "Reserved hours will return to the employee’s balance."}`}</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={e => {
            e.preventDefault();
            if (!review) return;
            update.mutate({ id: review.request.id, status: review.status, ...(reviewNote.trim() ? { reviewNote: reviewNote.trim() } : {}) }, {
              onSuccess: () => { setReview(null); toast({ title: review.status === "cancelled" ? "Leave record cancelled" : "Leave request reviewed" }); },
            });
          }}>
            <div className="space-y-2"><Label htmlFor="pto-review-note">Review note (optional)</Label><Textarea id="pto-review-note" value={reviewNote} disabled={update.isPending} onChange={e => setReviewNote(e.target.value)} data-testid="input-pto-review-note" /></div>
            {update.isError && <p role="alert" className="text-sm text-destructive">{update.error.message}</p>}
            <div className="flex gap-3"><Button type="button" variant="outline" className="flex-1" disabled={update.isPending} onClick={() => setReview(null)}>Keep unchanged</Button><Button type="submit" variant={review?.status === "cancelled" ? "destructive" : "default"} className="flex-1" disabled={update.isPending} data-testid="button-confirm-pto-review">{update.isPending ? "Saving…" : reviewTitle}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
