import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown } from "lucide-react";
import { LEAVE_DAY_HOURS, LEAVE_DAY_MINUTES } from "@shared/timeclock/leave";
import { EditIcon } from "@/components/ds/edit-icon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { FieldStack } from "@/components/ui/field-stack";
import { nativeSelectClass } from "@/components/ui/kit-styles";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { easternToday, leaveLabel, ptoDate, ptoDays, usePto, usePtoAllowance, useRecordLeave, useReviewPto, type LeaveType, type PtoBalance, type PtoData, type PtoRequest } from "@/pages/timeclock-app/hooks/use-pto";
import { isSubcontractor, workerName, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { useToast } from "@/hooks/use-toast";

type Employee = WorkerIdentity & { id: string; isActive?: boolean | null };
type ReviewStatus = "approved" | "rejected" | "cancelled";
const dialogClass = "tc-datetime-fields min-w-0 grid-cols-[minmax(0,1fr)] max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6";
const actionsClass = "flex flex-wrap gap-2 [&_button]:flex-auto";
const maxAllowanceDays = 8784 / LEAVE_DAY_HOURS; // Existing annual allowance API limit.

function days(minutes: number) {
  return `${ptoDays(minutes, 5)} ${minutes === LEAVE_DAY_MINUTES ? "day" : "days"}`;
}

function approvalIssue(request: PtoRequest, today: string) {
  if (request.status !== "pending") return;
  if (request.minutes !== LEAVE_DAY_MINUTES) return "Only full days can be approved. Reject this request and record a full day if needed.";
  if (request.leaveType === "sick" && request.date > today) return "Sick days can’t be approved in advance.";
}

function balanceFor(data: PtoData, employee: Employee, type: LeaveType): PtoBalance {
  return (type === "pto" ? data.balances : data.sickBalances).find(b => b.userId === employee.id) ?? {
    userId: employee.id, displayName: workerName(employee),
    allowedMinutes: 0, approvedMinutes: 0, pendingMinutes: 0, remainingMinutes: 0,
  };
}

function AllowanceEditor({ year, balance, next, leaveType, close }: {
  year: number; balance: PtoBalance; next?: PtoBalance; leaveType: LeaveType; close: () => void;
}) {
  const { toast } = useToast();
  const allowance = usePtoAllowance();
  const [amount, setAmount] = useState(String(balance.allowedMinutes / LEAVE_DAY_MINUTES));
  const [alsoSetNextYear, setAlsoSetNextYear] = useState(false);
  // Older leave can include fractions. The new allowance must cover every reserved minute.
  const reserved = balance.approvedMinutes + balance.pendingMinutes;
  const minimum = Math.ceil(Math.max(reserved, alsoSetNextYear && next ? next.approvedMinutes + next.pendingMinutes : 0) / LEAVE_DAY_MINUTES);
  const valid = amount !== "" && Number.isInteger(Number(amount)) && Number(amount) >= minimum && Number(amount) <= maxAllowanceDays;
  return (
    <Dialog open onOpenChange={open => { if (!open && !allowance.isPending) close(); }}>
      <DialogContent className={dialogClass}>
        <DialogHeader>
          <DialogTitle>Annual {leaveLabel(leaveType)} allowance</DialogTitle>
          <DialogDescription>{balance.displayName} · {year}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => {
          e.preventDefault();
          if (!valid || allowance.isPending || (alsoSetNextYear && !next)) return;
          allowance.mutate({
            userId: balance.userId, year, hours: Number(amount) * LEAVE_DAY_HOURS, leaveType,
            ...(alsoSetNextYear ? { alsoSetNextYear: true } : {}),
          }, { onSuccess: () => { close(); toast({ title: "Leave allowance updated" }); } });
        }}>
          <FieldStack>
            <Label htmlFor="pto-allowance">Annual allowance (days)</Label>
            <Input id="pto-allowance" type="number" inputMode="numeric" min={minimum} max={maxAllowanceDays} step={1} required
              value={amount} disabled={allowance.isPending} onChange={e => { allowance.reset(); setAmount(e.target.value); }}
              aria-describedby="pto-allowance-help" data-testid="input-pto-allowance" />
            <p id="pto-allowance-help" className="text-xs text-muted-foreground" aria-live="polite">
              {Number(amount) > maxAllowanceDays ? "This amount exceeds the annual limit." : valid ? `${days(Number(amount) * LEAVE_DAY_MINUTES - reserved)} left in ${year} after ${days(balance.approvedMinutes)} approved and ${days(balance.pendingMinutes)} pending.`
                : `Enter whole days. The minimum is ${minimum} to cover approved and pending leave.`}
            </p>
          </FieldStack>
          {next && <div className="flex items-start gap-3">
            <Checkbox id="pto-next-year" className="mt-0.5" checked={alsoSetNextYear} disabled={allowance.isPending}
              onCheckedChange={checked => { allowance.reset(); setAlsoSetNextYear(checked === true); }} data-testid="checkbox-pto-next-year" />
            <Label htmlFor="pto-next-year" className="cursor-pointer leading-5">
              Also set {year + 1} to this amount
              <span className="block text-xs font-normal text-muted-foreground">Current {year + 1} allowance · {days(next.allowedMinutes)}</span>
            </Label>
          </div>}
          {allowance.isError && <p role="alert" className="text-sm text-destructive">{allowance.error.message}</p>}
          <div className={actionsClass}>
            <Button type="button" variant="outline" disabled={allowance.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={allowance.isPending || !valid || (alsoSetNextYear && !next)} data-testid="button-save-pto-allowance">
              {allowance.isPending ? "Saving…" : "Save allowance"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RecordLeave({ employee, current, next, close }: {
  employee: Employee; current: PtoData; next?: PtoData; close: (saved?: boolean) => void;
}) {
  const { toast } = useToast();
  const record = useRecordLeave();
  const today = easternToday();
  const [leaveType, setLeaveType] = useState<LeaveType>("pto");
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const period = date.startsWith(String(current.year)) ? current : next;
  const balance = period && balanceFor(period, employee, leaveType);
  const available = balance && balance.remainingMinutes >= LEAVE_DAY_MINUTES;
  return (
    <Dialog open onOpenChange={open => { if (!open && !record.isPending) close(); }}>
      <DialogContent className={dialogClass}>
        <DialogHeader>
          <DialogTitle>Record paid leave</DialogTitle>
          <DialogDescription>{workerName(employee)} · This approves one full day and adds {LEAVE_DAY_HOURS} hours of straight-time pay.</DialogDescription>
        </DialogHeader>
        <form className="min-w-0 space-y-4" onSubmit={e => {
          e.preventDefault();
          if (!date || !available || record.isPending) return;
          record.mutate({ userId: employee.id, leaveType, date, hours: LEAVE_DAY_HOURS, ...(notes.trim() ? { notes: notes.trim() } : {}) }, {
            onSuccess: () => { close(true); toast({ title: "Paid leave recorded", description: "Balance and unpaid payroll updated." }); },
          });
        }}>
          <fieldset disabled={record.isPending} className="min-w-0 space-y-4">
            <FieldStack>
              <Label htmlFor="record-leave-type">Leave type</Label>
              <select id="record-leave-type" className={nativeSelectClass + " w-full"}
                value={leaveType} onChange={e => {
                  record.reset();
                  setLeaveType(e.target.value as LeaveType);
                  if (e.target.value === "sick" && date > today) setDate(today);
                }} data-testid="select-leave-type">
                <option value="pto">PTO</option><option value="sick">Sick leave</option>
              </select>
            </FieldStack>
            <FieldStack>
              <Label htmlFor="record-leave-date">Date (Eastern Time)</Label>
              <Input id="record-leave-date" type="date" required value={date} min={`${current.year}-01-01`}
                max={leaveType === "sick" ? today : `${next?.year ?? current.year}-12-31`}
                onChange={e => { record.reset(); setDate(e.target.value); }} data-testid="input-leave-date" />
              {date && balance && <p className="text-sm text-muted-foreground" aria-live="polite">
                {available ? `${days(balance.remainingMinutes)} left · ${days(balance.remainingMinutes - LEAVE_DAY_MINUTES)} after this entry`
                  : `Less than one day left. Check the ${period.year} allowance first.`}
              </p>}
            </FieldStack>
            <FieldStack>
              <Label htmlFor="record-leave-notes">Notes (optional)</Label>
              <Textarea id="record-leave-notes" maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} data-testid="input-leave-notes" />
            </FieldStack>
          </fieldset>
          {record.isError && <p role="alert" className="text-sm text-destructive">{record.error.message}</p>}
          <div className={actionsClass}>
            <Button type="button" variant="outline" disabled={record.isPending} onClick={() => close()}>Cancel</Button>
            <Button type="submit" disabled={record.isPending || !available || !date} data-testid="button-save-leave">{record.isPending ? "Recording…" : "Record day"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Shared by Settings and the scoped employee Leave action in Users. */
export function AdminPtoSettings({ userId, defaultOpen = false }: { userId?: string; defaultOpen?: boolean }) {
  const { toast } = useToast();
  const today = easternToday();
  const year = Number(today.slice(0, 4));
  const [editing, setEditing] = useState<{ employee: Employee; leaveType: LeaveType } | null>(null);
  const [review, setReview] = useState<{ request: PtoRequest; status: ReviewStatus } | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [recordFor, setRecordFor] = useState<Employee | null>(null);
  const query = usePto(year);
  const upcoming = usePto(year + 1);
  const employeesQuery = useQuery<Employee[]>({ queryKey: ["/api/admin/users"] });
  const update = useReviewPto();
  const employees = (employeesQuery.data ?? []).filter(u => u.isActive !== false && !isSubcontractor(u) && (!userId || u.id === userId));
  const employeeIds = new Set(employees.map(u => u.id));
  const requests = [...(query.data?.requests ?? []), ...(upcoming.data?.requests ?? []).filter(r => r.date.startsWith(String(year + 1)))]
    .filter(r => employeeIds.has(r.userId)).sort((a, b) =>
      Number(b.status === "pending") - Number(a.status === "pending") || b.date.localeCompare(a.date));
  const pending = requests.filter(r => r.status === "pending");
  const reviewTitle = review?.status === "approved" ? "Approve leave" : review?.status === "rejected" ? "Reject request" : "Cancel leave record";

  return (
    <Card data-testid="card-admin-pto">
      <Collapsible defaultOpen={!!userId || defaultOpen}>
        <CollapsibleTrigger
          className="group flex w-full items-center gap-2 rounded-xl px-5 py-4 text-left font-semibold tracking-tight hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
          data-testid="toggle-paid-leave"
        >
          <CalendarDays className="size-4 shrink-0" />
          Paid leave
          <span className="ml-auto text-xs font-medium tracking-normal text-muted-foreground">
            {query.isError || upcoming.isError || employeesQuery.isError ? "Check requests"
              : pending.length ? <Badge>{pending.length} pending</Badge> : `PTO & sick · ${year}`}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent asChild>
          <CardContent className="space-y-3 px-4 sm:px-5">
            {query.isLoading || employeesQuery.isLoading ? <div className="space-y-3"><Skeleton className="h-12 w-full" /></div> : !query.data || query.isError || employeesQuery.isError ? (
              <div role="alert" className="space-y-2"><p className="text-sm text-destructive">{query.error?.message || employeesQuery.error?.message}</p><Button variant="outline" onClick={() => { query.refetch(); employeesQuery.refetch(); }}>Retry paid leave</Button></div>
            ) : (
              <>
                <section className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-2">
                    <h3 className="text-sm font-semibold">{showHistory ? "Leave history" : pending.length ? "Requests" : "No pending requests"}</h3>
                    <Button size="sm" variant="ghost" className="px-0 text-brand" onClick={() => setShowHistory(!showHistory)}>{showHistory ? "Show pending only" : "History & corrections"}</Button>
                  </div>
                  {upcoming.isError && <div role="alert" className="text-sm text-muted-foreground">
                    Couldn’t load leave for {year + 1}. <Button size="sm" variant="outline" onClick={() => upcoming.refetch()}>Retry</Button>
                  </div>}
                  {!upcoming.isError && (upcoming.isLoading || (showHistory && !requests.length)) && <p className="text-sm text-muted-foreground">
                    {upcoming.isLoading ? "Checking requests…" : "No leave recorded."}
                  </p>}
                  {(showHistory ? requests : pending).map(request => {
                    const issue = approvalIssue(request, today);
                    return (
                      <div key={request.id} className="rounded-lg border border-line p-3 space-y-2" data-testid={`admin-pto-request-${request.id}`}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 break-words text-sm"><p className="font-medium">{workerName(employees.find(e => e.id === request.userId))}</p><p className="text-muted-foreground">{leaveLabel(request.leaveType)} · {ptoDate(request.date)} · {days(request.minutes)}</p></div>
                          {showHistory && <Badge variant={request.status === "approved" ? "default" : "secondary"} className="capitalize">{request.status}</Badge>}
                        </div>
                        {request.sourceEventId && <p className="text-xs text-muted-foreground">Recorded from an approved calendar event</p>}
                        {request.notes && <p className="text-sm break-words">{request.notes}</p>}
                        {request.reviewNote && <p className="text-xs text-muted-foreground break-words">Review · {request.reviewNote}</p>}
                        {issue && <p className="text-xs text-muted-foreground">{issue}</p>}
                        {(request.status === "pending" || request.status === "approved") && <div className="flex flex-wrap gap-2">
                          {(request.status === "pending" ? ["approved", "rejected", "cancelled"] as const : ["cancelled"] as const).map(status => (
                            <Button key={status} size="sm" variant={status === "approved" ? "default" : "outline"} disabled={status === "approved" && !!issue}
                              data-testid={`button-${status === "approved" ? "approve" : status === "rejected" ? "reject" : "cancel"}-pto-${request.id}`}
                              onClick={() => { update.reset(); setReviewNote(""); setReview({ request, status }); }}>{status === "approved" ? "Approve" : status === "rejected" ? "Reject" : "Cancel record"}</Button>
                          ))}
                        </div>}
                      </div>
                    );
                  })}
                </section>
                <section className="border-t border-line pt-3">
                  <h3 className="text-sm font-semibold">Days left · {year}</h3>
                  <p className="mt-1 text-xs leading-4 text-muted-foreground">Select a balance to set annual days. Pending days are reserved.</p>
                  {employees.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No eligible employees available.</p> : (
                    <table className="mt-2 w-full table-fixed text-sm">
                      <thead className="text-xs text-muted-foreground">
                        <tr>
                          <th scope="col" className="py-1.5 text-left font-medium">Employee</th>
                          <th scope="col" className="w-[28%] font-medium">PTO</th>
                          <th scope="col" className="w-[28%] font-medium">Sick</th>
                        </tr>
                      </thead>
                      <tbody>
                        {employees.map(employee => (
                          <tr key={employee.id} className="border-t border-line">
                            <th scope="row" className="py-1.5 pr-1 text-left font-medium">
                              <div className="flex flex-wrap items-center justify-between gap-x-2">
                                <span className="min-w-0 [overflow-wrap:anywhere]">{workerName(employee)}</span>
                                <Button variant="ghost" size="sm" className="px-0 text-xs text-brand sm:px-2"
                                  aria-label={`Record leave for ${workerName(employee)}`}
                                  data-testid={`button-record-leave-${employee.id}`} onClick={() => setRecordFor(employee)}>Record leave</Button>
                              </div>
                            </th>
                            {(["pto", "sick"] as const).map(type => {
                              const balance = balanceFor(query.data, employee, type);
                              return (
                                <td key={type} className="py-1.5 pl-1">
                                  <button type="button" className="flex min-h-11 w-full flex-wrap items-center justify-center gap-x-1 rounded-md bg-muted/60 px-1 font-semibold tabular-nums text-brand hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                                    aria-label={`Set ${leaveLabel(type)} allowance for ${workerName(employee)}, ${days(balance.remainingMinutes)} left of ${days(balance.allowedMinutes)}`}
                                    data-testid={`button-${type}-allowance-${employee.id}`} onClick={() => setEditing({ employee, leaveType: type })}>
                                    <span className="min-w-0 [overflow-wrap:anywhere]">{ptoDays(balance.remainingMinutes, 5)}<span className="text-xs font-normal text-muted-foreground">/{ptoDays(balance.allowedMinutes, 5)}</span></span>
                                    <EditIcon />
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">Each day pays {LEAVE_DAY_HOURS} hours. Unused days expire December 31.</p>
                </section>
              </>
            )}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
      {editing && employeeIds.has(editing.employee.id) && query.data && <AllowanceEditor year={year} leaveType={editing.leaveType} close={() => setEditing(null)}
        balance={balanceFor(query.data, editing.employee, editing.leaveType)}
        next={upcoming.data && balanceFor(upcoming.data, editing.employee, editing.leaveType)} />}
      {recordFor && employeeIds.has(recordFor.id) && query.data && <RecordLeave employee={recordFor} current={query.data} next={upcoming.data}
        close={saved => { setRecordFor(null); if (saved) setShowHistory(true); }} />}
      <Dialog open={!!review && employeeIds.has(review.request.userId)} onOpenChange={open => { if (!open && !update.isPending) setReview(null); }}>
        <DialogContent className={dialogClass}>
          <DialogHeader><DialogTitle>{reviewTitle}</DialogTitle><DialogDescription>{review && `${leaveLabel(review.request.leaveType)} · ${ptoDate(review.request.date)} · ${days(review.request.minutes)}. ${review.status === "approved" ? "This adds straight-time pay." : review.status === "cancelled" ? "This restores the balance and removes the leave from unpaid payroll. Already-paid leave cannot be cancelled." : "This releases the reserved leave."}`}</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={e => {
            e.preventDefault();
            if (!review) return;
            update.mutate({ id: review.request.id, status: review.status, ...(reviewNote.trim() ? { reviewNote: reviewNote.trim() } : {}) }, {
              onSuccess: () => { setReview(null); toast({ title: review.status === "cancelled" ? "Leave record cancelled" : "Leave request reviewed" }); },
            });
          }}>
            <FieldStack><Label htmlFor="pto-review-note">Review note (optional)</Label><Textarea id="pto-review-note" maxLength={1000} value={reviewNote} disabled={update.isPending} onChange={e => setReviewNote(e.target.value)} data-testid="input-pto-review-note" /></FieldStack>
            {update.isError && <p role="alert" className="text-sm text-destructive">{update.error.message}</p>}
            <div className={actionsClass}><Button type="button" variant="outline" disabled={update.isPending} onClick={() => setReview(null)}>Keep unchanged</Button><Button type="submit" variant={review?.status === "cancelled" ? "destructive" : "default"} disabled={update.isPending} data-testid="button-confirm-pto-review">{update.isPending ? "Saving…" : reviewTitle}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
