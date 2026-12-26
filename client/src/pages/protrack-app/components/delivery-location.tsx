import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EditIcon } from "@/components/ds/edit-icon";
import { useToast } from "@/hooks/use-toast";
import type { Package } from "@shared/schema/protrack";
import { apiRequest, queryClient } from "../lib/queryClient";
import { packageLocationText } from "../lib/package-location";

export const DESTINATIONS = ["NextFab", "On site", "Ben's house"];

export function destination(value: string | null) {
  const label = value?.trim();
  if (!label || /^next\s*fab$/i.test(label)) return "NextFab";
  if (/^ben['’]s house$/i.test(label)) return "Ben's house";
  if (/^(?:(?:on|job)[\s-]?site|.+['’]s house)$/i.test(label)) return "On site";
  return packageLocationText(label);
}

type LocationPackage = Pick<Package, "id" | "deliveryLocation">;

export function DeliveryLocation({ pkg, view }: {
  pkg: LocationPackage;
  view: "card" | "list" | "detail";
}) {
  const label = destination(pkg.deliveryLocation);
  const testId = view === "detail" ? "detail" : (view === "card" ? "card-" : "") + pkg.id;
  return (
    <Badge
      variant="outline"
      className="h-6 min-w-0 max-w-[min(100%,130px)] shrink bg-surface-sunk px-1.5 py-0 text-ink"
      title={pkg.deliveryLocation ? label : "NextFab (default)"}
      data-testid={`badge-delivery-location-${testId}`}
    >
      <span className="truncate">{label}</span>
    </Badge>
  );
}

export function DeliveryLocationEditor({ pkg }: { pkg: LocationPackage }) {
  const [editing, setEditing] = useState(false);
  const { toast } = useToast();
  const update = useMutation({
    mutationFn: (deliveryLocation: string) => apiRequest("PATCH", `/api/packages/${pkg.id}`, { deliveryLocation }),
    onSuccess: () => {
      setEditing(false);
      return queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
    },
    onError: () => toast({ title: "Couldn’t update delivery location", variant: "destructive" }),
  });
  return (
    <>
      <div className="min-w-0">
        <h3 className="mb-0.5 text-xs text-muted-foreground">Delivery location</h3>
        <div className="flex min-h-9 items-center gap-1">
          <DeliveryLocation pkg={pkg} view="detail" />
          <Button type="button" size="inline" variant="ghost" className="size-7 shrink-0 text-muted-foreground"
            aria-label="Edit delivery location" aria-expanded={editing} disabled={update.isPending}
            onClick={() => setEditing(!editing)}>
            <EditIcon />
          </Button>
        </div>
      </div>
      {editing && (
        <div className="col-span-2 flex flex-wrap gap-1" role="group" aria-label="Choose delivery location">
          {DESTINATIONS.map(location => {
            const selected = !!pkg.deliveryLocation && destination(pkg.deliveryLocation) === location;
            return (
              <Button key={location} type="button" size="sm" inset="compact" className="flex-1"
                variant={selected ? "secondary" : "outline"} aria-pressed={selected}
                disabled={update.isPending} onClick={() => update.mutate(location)}>
                {location}
              </Button>
            );
          })}
        </div>
      )}
    </>
  );
}
