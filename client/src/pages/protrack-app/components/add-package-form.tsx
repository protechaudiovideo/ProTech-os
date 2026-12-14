// Add a package by hand (TRK-023) as a bottom sheet (D-45; a centred dialog on desktop): tracking number (5+
// characters), carrier (FedEx by default), the item's name, the P.O. (client or company) and one optional label.
// Labels above 44px inputs; the confirming button is primary and last.
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BottomSheet } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/pages/protrack-app/lib/queryClient";
import { isUnauthorizedError } from "@/pages/protrack-app/lib/authUtils";
import type { Carrier, Label } from "@shared/schema/protrack";

const addPackageSchema = z.object({
  trackingNumber: z.string().trim().min(5, "That tracking number is too short. Tracking numbers have at least 5 characters."),
  carrier: z.enum(["fedex", "ups", "usps", "amazon", "other"] as const),
  name: z.string().trim().min(1, "Give the package a name: the item, e.g. Sonos Amp (2)."),
  poNumber: z.string().trim().min(1, "Add the P.O.: the client's name, a company, or Business Expenses."),
  labelId: z.string().optional(),
});

type AddPackageFormData = z.infer<typeof addPackageSchema>;

const carriers: { value: Carrier; label: string }[] = [
  { value: "fedex", label: "FedEx" },
  { value: "ups", label: "UPS" },
  { value: "usps", label: "USPS" },
  { value: "amazon", label: "Amazon" },
  { value: "other", label: "Other" },
];

const control = "h-11 w-full rounded-lg border border-control-border bg-surface px-3 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Field({ id, label, error, help, children }: { id: string; label: string; error?: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-small font-medium text-ink">{label}</label>
      {children}
      {error ? <p className="text-small text-danger" role="alert">{error}</p> : help ? <p className="text-small text-ink-muted">{help}</p> : null}
    </div>
  );
}

export function AddPackageForm({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { toast } = useToast();
  const { data: labels = [] } = useQuery<Label[]>({ queryKey: ["/api/labels"] });
  const form = useForm<AddPackageFormData>({
    resolver: zodResolver(addPackageSchema),
    defaultValues: { trackingNumber: "", carrier: "fedex", name: "", poNumber: "", labelId: "" },
  });
  const { errors } = form.formState;

  const mutation = useMutation({
    mutationFn: async (data: AddPackageFormData) => {
      const { labelId, ...packageData } = data;
      const response = await apiRequest("POST", "/api/packages", packageData);
      const newPackage = await response.json();
      if (labelId) await apiRequest("POST", `/api/packages/${newPackage.id}/labels/${labelId}`);
      return newPackage;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Package added", description: "ProTrack is following it now." });
      form.reset();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      if (isUnauthorizedError(error)) { window.location.href = "/login"; return; }
      toast({ title: "Couldn't add the package", description: error.message || "Try again.", variant: "destructive" });
    },
  });

  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => { if (!o) form.reset(); onOpenChange(o); }}
      title="Add package"
      description="Search for the tracking number first: a package from an email is already here."
      testId="sheet-add-package"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel">Cancel</Button>
          <Button type="submit" form="pt-add-package" disabled={mutation.isPending} data-testid="button-submit-package">
            {mutation.isPending ? "Adding…" : "Add package"}
          </Button>
        </>
      }
    >
      <form id="pt-add-package" onSubmit={form.handleSubmit((d) => mutation.mutate(d))} className="space-y-4 pb-1" noValidate>
        <Field id="pt-add-tracking" label="Tracking number" error={errors.trackingNumber?.message}>
          <Input id="pt-add-tracking" autoComplete="off" autoCapitalize="characters" className={cn(control, "font-mono")} {...form.register("trackingNumber")} data-testid="input-tracking-number" />
        </Field>
        <Field id="pt-add-carrier" label="Carrier">
          <select id="pt-add-carrier" className={control} {...form.register("carrier")} data-testid="select-carrier">
            {carriers.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
        <Field id="pt-add-name" label="Package name" error={errors.name?.message} help="The item only, e.g. Sonos Amp (2).">
          <Input id="pt-add-name" className={control} {...form.register("name")} data-testid="input-package-name" />
        </Field>
        <Field id="pt-add-po" label="P.O." error={errors.poNumber?.message} help="The client's name, a company, or Business Expenses.">
          <Input id="pt-add-po" className={control} {...form.register("poNumber")} data-testid="input-po-number" />
        </Field>
        <Field id="pt-add-label" label="Label (optional)">
          <select id="pt-add-label" className={control} {...form.register("labelId")} data-testid="select-label">
            <option value="">No label</option>
            {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
      </form>
    </BottomSheet>
  );
}
