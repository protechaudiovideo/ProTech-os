import { Navigation } from "lucide-react";
import { directionsUrl } from "@/lib/directions";
import { cn } from "@/lib/utils";

export function SiteDirections({ address, showAddress = false }: { address: string; showAddress?: boolean }) {
  return (
    <a href={directionsUrl(address)} target="_blank" rel="noopener noreferrer"
      title="Directions in Google Maps" aria-label={`Directions to ${address} in Google Maps`}
      data-tap="inline"
      className={cn("flex text-brand hover:underline", showAddress
        ? "items-start gap-1 text-label"
        : "size-control-compact shrink-0 items-center justify-center rounded-full hover:bg-brand-soft")}>
      <Navigation aria-hidden className={showAddress ? "size-icon shrink-0" : "size-icon-tool"} />
      {showAddress && <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{address}</span>}
    </a>
  );
}
