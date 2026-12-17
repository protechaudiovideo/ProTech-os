import { useMutation } from "@tanstack/react-query";
import { Archive, Ban, Trash2 } from "lucide-react";
import type { Package } from "@shared/schema/protrack";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useTemporaryArchive } from "../contexts/temporary-archive";
import { packageTitle } from "../lib/package-title";
import { apiRequest, queryClient } from "../lib/queryClient";
import { REVIEW_URL } from "./tracking-review";

type Props = {
  packages: Package[];
  onDismiss: () => void;
  onComplete: () => void;
};

export function PackageActionsDialog({ packages, onDismiss, onComplete }: Props) {
  const { archive } = useTemporaryArchive();
  const { toast } = useToast();
  const ids = packages.map(pkg => pkg.id);
  const multiple = ids.length > 1;
  const cancelable = packages.filter(pkg => pkg.status !== "canceled");
  const change = useMutation({
    mutationFn: async (action: "delete" | "cancel") => {
      if (action === "delete") {
        if (multiple) await apiRequest("POST", "/api/packages/bulk-delete", { packageIds: ids });
        else await apiRequest("DELETE", `/api/packages/${ids[0]}`);
      } else {
        for (const pkg of cancelable) {
          await apiRequest("PATCH", `/api/packages/${pkg.id}/status`, { status: "canceled" });
        }
      }
    },
    onSuccess: (_, action) => {
      toast({ title: action === "delete" ? (multiple ? "Packages deleted" : "Package deleted") : "Marked as canceled" });
      onComplete();
    },
    onSettled: () => {
      for (const key of ["/api/packages", "/api/packages/returns", "/api/admin/audit-logs", REVIEW_URL]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const row = "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  const hint = "mt-0.5 block text-xs font-normal text-muted-foreground";

  return (
    <Dialog open onOpenChange={open => { if (!open && !change.isPending) onDismiss(); }}>
      <DialogContent className="z-[320] max-w-sm gap-2 p-4" overlayClassName="z-[320]" data-testid="package-actions">
        <DialogHeader className="pr-8">
          <DialogTitle>Package actions</DialogTitle>
          <DialogDescription className="line-clamp-2">{multiple ? `${ids.length} packages selected` : packageTitle(packages[0])}</DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-border">
          <button type="button" className={row} disabled={change.isPending} aria-label="Archive" data-testid="button-archive-package"
            onClick={() => { archive(ids); onComplete(); toast({ title: "Archived until refresh" }); }}>
            <Archive className="size-5 shrink-0" />
            <span>Archive<span className={hint}>Hide until you refresh or sync.</span></span>
          </button>
          <button type="button" className={row} disabled={change.isPending || !cancelable.length} aria-label="Order canceled"
            data-testid="button-cancel-package" onClick={() => change.mutate("cancel")}>
            <Ban className="size-5 shrink-0" />
            <span>Order canceled<span className={hint}>Record a cancellation in Package Track only.</span></span>
          </button>
          <button type="button" className={row + " text-destructive"} disabled={change.isPending} aria-label="Delete"
            data-testid="button-delete-confirm" onClick={() => change.mutate("delete")}>
            <Trash2 className="size-5 shrink-0" />
            <span>Delete<span className={hint}>Remove permanently and block future imports.</span></span>
          </button>
        </div>
        {change.isError && <p role="alert" className="text-sm text-destructive">Couldn’t finish this action. Check the package list and try again.</p>}
      </DialogContent>
    </Dialog>
  );
}
