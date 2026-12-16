import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, queryClient } from "@/pages/timeclock-app/lib/queryClient";
import { workerName, type WorkerIdentity } from "@/pages/timeclock-app/lib/workers";
import { useToast } from "@/hooks/use-toast";

type Worker = WorkerIdentity & { id: string; hourlyRate?: number | null };

export function SubcontractorDialog({ worker, onClose }: { worker: Worker | null; onClose: () => void }) {
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState(worker ? workerName(worker) : "");
  const [email, setEmail] = useState(worker?.email || "");
  const [vendorCompany, setVendorCompany] = useState(worker?.vendorCompany || "");
  const [hourlyRate, setHourlyRate] = useState(worker?.hourlyRate == null ? "" : String(worker.hourlyRate));
  const [endDate, setEndDate] = useState(worker?.endDate || "");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const data = { displayName: displayName.trim(), email: email.trim() || null, vendorCompany: vendorCompany.trim() || null, hourlyRate: Number(hourlyRate), endDate: endDate || null };
      return worker
        ? apiRequest("PATCH", `/api/admin/users/${worker.id}`, data)
        : apiRequest("POST", "/api/admin/users", { ...data, employmentType: "subcontractor" });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/time-adjustment/users"] });
      toast({ title: worker ? "Subcontractor updated" : "Subcontractor added" });
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="tc-datetime-fields max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{worker ? "Edit Subcontractor" : "Add Subcontractor"}</DialogTitle>
          <DialogDescription>Tracking only. Admins record their project hours. No sign-in, employee role, payroll, or PTO access.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (!displayName.trim() || !hourlyRate.trim() || !Number.isFinite(Number(hourlyRate)) || Number(hourlyRate) < 0) {
            setError("Enter a display name and an hourly rate of zero or greater.");
            return;
          }
          setError("");
          save.mutate();
        }}>
          <div className="space-y-2"><Label htmlFor="sub-name">Display name *</Label><Input id="sub-name" data-testid="input-subcontractor-name" required value={displayName} onChange={e => setDisplayName(e.target.value)} /></div>
          <div className="space-y-2"><Label htmlFor="sub-rate">Hourly rate ($) *</Label><Input id="sub-rate" data-testid="input-subcontractor-rate" required inputMode="decimal" type="number" min="0" step="0.01" value={hourlyRate} onChange={e => setHourlyRate(e.target.value)} /></div>
          <fieldset className="min-w-0 space-y-3 rounded-xl border border-line p-3">
            <legend className="px-1 text-sm font-medium text-ink-muted">Optional details</legend>
            <div className="space-y-2"><Label htmlFor="sub-vendor">Vendor company</Label><Input id="sub-vendor" data-testid="input-subcontractor-vendor" value={vendorCompany} onChange={e => setVendorCompany(e.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="sub-email">Email</Label><Input id="sub-email" data-testid="input-subcontractor-email" type="email" value={email} onChange={e => setEmail(e.target.value)} /></div>
            <div className="space-y-2"><Label className="inline-flex items-center gap-1.5" htmlFor="sub-end"><CalendarDays className="size-4 text-brand" aria-hidden />End date</Label><Input className="min-h-11 dark:[color-scheme:dark] [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-100" id="sub-end" data-testid="input-subcontractor-end-date" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} /><p className="text-xs text-muted-foreground">Keep historical hours in reports when the engagement ends. Archive the worker when no longer needed.</p></div>
          </fieldset>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-3 pt-2 [&_button]:min-h-11">
            <Button type="button" variant="outline" className="flex-1" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button className="flex-1" type="submit" disabled={save.isPending} data-testid="button-save-subcontractor">{save.isPending ? "Saving..." : "Save Subcontractor"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
