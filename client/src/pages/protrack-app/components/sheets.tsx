// ProTrack's choices as bottom sheets (D-45, docs/design-system/component-Sheet.md): process into a storage location
// (TRK-034/035, one sheet for a single package and for many), change the status (TRK-033), and confirms that say
// what is lost. On desktop each is a centred dialog (BottomSheet does that).
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { BottomSheet, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { SETTABLE_STATUSES, STORAGE_LOCATIONS, statusLook } from "@/pages/protrack-app/lib/package-status";
import type { PackageStatus } from "@shared/schema/protrack";

/** A full-width choice row in a sheet: tap to choose, a check on the chosen one. */
export function ChoiceRow({ selected, onClick, children, testId }: { selected: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        "flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[15px] text-ink",
        "hover:bg-surface-sunk/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
        selected && "bg-brand-soft font-semibold text-brand-ink hover:bg-brand-soft",
      )}
      data-testid={testId}
    >
      <span className="min-w-0 truncate">{children}</span>
      {selected && <Check className="size-4 shrink-0" aria-hidden />}
    </button>
  );
}

export function ChoiceList({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="radiogroup" aria-label={label} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {children}
    </div>
  );
}

/** Process one or many packages into a storage location (Locker, On-Site, Van, Ben's House or typed). */
export function ProcessSheet({ open, onOpenChange, packageIds, title, onDone }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  packageIds: string[];
  /** The package's name when there is one package. */
  title?: string;
  onDone?: (processed: number) => void;
}) {
  const { toast } = useToast();
  const [choice, setChoice] = useState("locker");
  const [custom, setCustom] = useState("");
  useEffect(() => { if (open) { setChoice("locker"); setCustom(""); } }, [open]);

  const mutation = useMutation({
    mutationFn: async (processedLocation: string): Promise<{ processed: number; skippedForPhotos: number }> => {
      // One package: the status route (audited as "process", "Stored in …"); many: the bulk route (TRK-035).
      if (packageIds.length === 1) {
        try {
          await apiRequest("PATCH", `/api/packages/${packageIds[0]}/status`, { status: "processed", processedLocation });
          return { processed: 1, skippedForPhotos: 0 };
        } catch (error) {
          if (/PHOTOS_REQUIRED|photos? required/i.test((error as Error).message)) return { processed: 0, skippedForPhotos: 1 };
          throw error;
        }
      }
      const res = await apiRequest("POST", "/api/packages/bulk-process", { packageIds, processedLocation });
      return res.json();
    },
    onSuccess: (data) => {
      if (data.skippedForPhotos > 0) {
        toast({
          title: "Photo needed first",
          description: data.processed > 0
            ? `${data.processed} processed. ${data.skippedForPhotos} skipped: take at least 1 photo of each before processing.`
            : "Take at least 1 photo of the package before processing it.",
          variant: "destructive",
        });
      } else if (data.processed > 0) {
        toast({ title: data.processed === 1 ? "Package processed" : `${data.processed} packages processed` });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      onOpenChange(false);
      onDone?.(data.processed);
    },
    onError: () => toast({ title: "Couldn't process", description: "Check the connection and try again.", variant: "destructive" }),
  });

  const location = choice === "__custom" ? custom.trim() : choice;
  const n = packageIds.length;
  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => !mutation.isPending && onOpenChange(o)}
      title={n > 1 ? `Process ${n} packages` : "Process package"}
      description={n > 1 ? "Where are they stored? Each needs at least one photo." : `Where is ${title ? `"${title}"` : "it"} stored?`}
      testId="sheet-process"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending} data-testid="button-process-location-cancel">Cancel</Button>
          <Button onClick={() => location && mutation.mutate(location)} disabled={!location || mutation.isPending} data-testid="button-process-location-confirm">
            {mutation.isPending ? "Processing…" : "Process"}
          </Button>
        </>
      }
    >
      <ChoiceList label="Storage location">
        {STORAGE_LOCATIONS.map((l) => (
          <ChoiceRow key={l.value} selected={choice === l.value} onClick={() => setChoice(l.value)} testId={`option-location-${l.value.toLowerCase().replace(/[^a-z]+/g, "-")}`}>{l.label}</ChoiceRow>
        ))}
        <ChoiceRow selected={choice === "__custom"} onClick={() => setChoice("__custom")} testId="option-location-custom">Somewhere else…</ChoiceRow>
      </ChoiceList>
      {choice === "__custom" && (
        <div className="mt-3">
          <label htmlFor="pt-custom-location" className="mb-1 block text-small font-medium text-ink">Storage location</label>
          <Input id="pt-custom-location" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="e.g. Garcia garage shelf" className="h-11 text-base" autoFocus data-testid="input-custom-process-location" />
        </div>
      )}
    </BottomSheet>
  );
}

/** Change a package's status by hand (TRK-033); Processed asks for the storage location. */
export function StatusSheet({ open, onOpenChange, current, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: PackageStatus;
  onPick: (status: PackageStatus) => void;
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title="Change status" description="Carriers miss scans; set what really happened." testId="sheet-status">
      <ChoiceList label="Status">
        {SETTABLE_STATUSES.map((s) => {
          const look = statusLook(s);
          return (
            <ChoiceRow key={s} selected={current === s} onClick={() => { onOpenChange(false); if (s !== current) onPick(s); }} testId={`option-status-${s}`}>
              <StatusBadge tone={look.tone}>{look.label}</StatusBadge>
            </ChoiceRow>
          );
        })}
      </ChoiceList>
    </BottomSheet>
  );
}

/** A confirm that says what is lost; the confirming button is destructive and last. */
export function ConfirmSheet({ open, onOpenChange, title, description, confirmLabel, onConfirm, pending, testId, destructive = true }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  testId: string;
  destructive?: boolean;
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      testId={`sheet-${testId}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending} data-testid={`${testId}-cancel`}>Cancel</Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={onConfirm} disabled={pending} data-testid={`${testId}-confirm`}>{pending ? "Working…" : confirmLabel}</Button>
        </>
      }
    />
  );
}
