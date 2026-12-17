import { useMutation } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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

export function DeliveryLocation({ pkg, view }: {
  pkg: Pick<Package, "id" | "deliveryLocation">;
  view: "card" | "list" | "detail";
}) {
  const { toast } = useToast();
  const update = useMutation({
    mutationFn: (deliveryLocation: string) => apiRequest("PATCH", `/api/packages/${pkg.id}`, { deliveryLocation }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/packages"] }),
    onError: () => toast({ title: "Couldn’t update delivery location", variant: "destructive" }),
  });
  const label = destination(pkg.deliveryLocation);
  const detail = view === "detail";
  const testId = detail ? "detail" : (view === "card" ? "card-" : "") + pkg.id;
  return (
    <div className={detail ? "min-w-0" : "shrink-0"} onClick={event => event.stopPropagation()}>
      {/* Leave the implicit default unselected so choosing NextFab explicitly still saves it. */}
      <Select value={pkg.deliveryLocation ? label : ""} onValueChange={value => update.mutate(value)} disabled={update.isPending}>
        <SelectTrigger
          className={detail ? "md:h-8" : "-my-1 h-8 min-h-0 w-auto max-w-[130px] rounded-md border-0 bg-transparent gap-0.5 p-0 text-xs font-medium shadow-none data-[placeholder]:text-foreground md:text-xs [&>svg]:size-3 [&>svg]:opacity-60 [&>span]:!inline-flex"}
          aria-label={`Delivery location, ${label}`}
          title={pkg.deliveryLocation ? label : "NextFab (default)"}
          data-testid={`select-delivery-location-${testId}`}
        >
          <span className={detail ? "truncate" : "h-6 min-w-0 items-center gap-0.5 rounded-md bg-surface-sunk px-1.5"}>
            <span className="truncate"><SelectValue placeholder={label}>{label}</SelectValue></span>
          </span>
        </SelectTrigger>
        <SelectContent>
          {DESTINATIONS.map(location => <SelectItem key={location} value={location}>{location}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
