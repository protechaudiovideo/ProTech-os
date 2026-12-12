// The D-Tools difference report on a job's materials list (SPN-052): matches D-Tools, or what is missing,
// extra or changed (units vs rows), with "Merge from D-Tools" and "Mark reconciled" for managers. Purchasing
// will require the list to be reconciled.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronRight, GitCompareArrows, RefreshCw } from "lucide-react";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Badge } from "@/pages/projects-app/components/ui/badge";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useToast } from "@/pages/projects-app/hooks/use-toast";

interface DiffLine { key: string; label: string; kind: "same" | "missing" | "extra" | "changed"; action: string; dtools: { rows: number; units: number }; local: { rows: number; units: number }; note?: string }
interface Report {
  id: string; trigger: string; createdAt: string; needsReview: number; reconciledAt: string | null; reconciledByName: string | null;
  summary: { dtoolsRows: number; dtoolsUnits: number; localRows: number; localUnits: number; missing: number; extra: number; changed: number; added: number; updated: number; dropped: number; needsReview: number };
  lines: DiffLine[];
}

const KIND: Record<DiffLine["kind"], string> = { same: "Same", missing: "Missing here", extra: "Not in D-Tools", changed: "Different quantity" };

export function DToolsDiffPanel({ projectId, linked }: { projectId: string; linked: boolean }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const key = ["/api/projects", projectId, "dtools-diff"];
  const { data } = useQuery<{ report: Report | null; reconciled: boolean }>({ queryKey: key });
  const canManage = user?.role === "admin" || user?.role === "manager";
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId] });
  };
  const merge = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/projects/${projectId}/dtools-merge`, {})).json(),
    onSuccess: (r: Report) => { refresh(); toast({ title: r.needsReview ? `${r.needsReview} difference(s) to review` : "Matches D-Tools" }); },
    onError: (e: Error) => toast({ title: "Not merged", description: e.message.replace(/^\d+: /, ""), variant: "destructive" }),
  });
  const reconcile = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/projects/${projectId}/dtools-diff/reconcile`, {}),
    onSuccess: () => { refresh(); toast({ title: "Marked reconciled" }); },
  });
  const report = data?.report;
  if (!report && !linked) return null;
  const s = report?.summary;
  const differences = report?.lines.filter((l) => l.kind !== "same") ?? [];
  // Plan 5.9: a list made from an accepted ProTech OS proposal is reconciled with the proposal, not D-Tools.
  const fromProposal = report?.trigger === "proposal";
  // D-43: lists brought over by the D-Tools move-out wait for a person to check them before anything is ordered.
  const moved = report?.trigger === "dtools_move";
  const source = fromProposal ? "Proposal" : "D-Tools";
  return (
    <div className="rounded-md border bg-card p-3 text-sm" data-testid="panel-dtools-diff">
      <div className="flex flex-wrap items-center gap-2">
        <GitCompareArrows className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="font-medium">{fromProposal ? "From the accepted proposal" : "D-Tools comparison"}</span>
        {report ? (
          data?.reconciled ? (
            <Badge variant="secondary" className="bg-green-500/10 text-green-700 dark:text-green-400" data-testid="badge-reconciled">
              <CheckCircle2 className="mr-1 h-3 w-3" /> Reconciled
            </Badge>
          ) : (
            <Badge variant="secondary" className="bg-amber-500/15 text-amber-800 dark:text-amber-400" data-testid="badge-not-reconciled">
              {moved ? "Imported from D-Tools — not reconciled" : `${report.needsReview} to review`}
            </Badge>
          )
        ) : (
          <span className="text-muted-foreground">Not compared yet</span>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {canManage && linked && (
            <Button variant="outline" size="sm" disabled={merge.isPending} onClick={() => merge.mutate()} data-testid="button-dtools-merge">
              <RefreshCw className="mr-1 h-3.5 w-3.5" /> Merge from D-Tools
            </Button>
          )}
          {canManage && report && !data?.reconciled && (
            <Button size="sm" disabled={reconcile.isPending} onClick={() => reconcile.mutate()} data-testid="button-dtools-reconcile">Mark reconciled</Button>
          )}
        </div>
      </div>
      {s && (
        <button className="mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} data-testid="button-dtools-diff-details">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {source} {s.dtoolsUnits} units in {s.dtoolsRows} lines · here {s.localUnits} units in {s.localRows} rows · {s.missing} missing, {s.extra} extra, {s.changed} changed
          {report?.reconciledByName && data?.reconciled ? ` · ${report.reconciledByName}` : ""}
        </button>
      )}
      {open && differences.length > 0 && (
        <ul className="mt-2 divide-y rounded border">
          {differences.map((l) => (
            <li key={l.key} className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5">
              <span className="min-w-0 truncate">{l.label}</span>
              <span className="text-xs text-muted-foreground">
                {KIND[l.kind]} · {source} {l.dtools.units} / here {l.local.units}
                {l.action === "needs_review" ? " · to review" : l.note ? ` · ${l.note}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
