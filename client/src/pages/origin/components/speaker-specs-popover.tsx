import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Info, Loader2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rowMeta, rowTitle } from "@/components/ui/collection-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface SpeakerSpecs {
  id: string;
  name: string;
  manufacturer: string;
  series: string;
  category: string;
  powerWatts: number | null;
  powerRaw: string | null;
  impedanceOhms: number | null;
  impedanceRaw: string | null;
  hasLowZ: boolean;
  hasHiZ: boolean;
  hiZTaps: Array<{ wattage: number; voltage: string }>;
  isSubwoofer: boolean;
  sensitivity: string | null;
  frequencyResponse: string | null;
  speakerType: string | null;
  woofer: string | null;
  tweeter: string | null;
  mounting: string | null;
  outdoor: string | null;
  cutout: string | null;
  mountingDepth: string | null;
  dimensions: string | null;
  notes: string | null;
  datasheetUrl: string | null;
}

function SpecRow({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-xs">
      <dt className="max-w-[48%] shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </div>
  );
}

export function SpeakerSpecsPopover({ speakerId, speakerName }: { speakerId: string; speakerName: string }) {
  const [open, setOpen] = useState(false);
  // A builder row is reused when its model changes. Cache details by speaker,
  // under the key invalidated by the catalog editor, and load only on demand.
  const { data: specs, isPending, isError, refetch } = useQuery<SpeakerSpecs>({
    queryKey: ["/api/origin/speakers", speakerId, "specs"],
    enabled: open,
    retry: false,
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button" variant="ghost" size="icon" tabIndex={0}
          className="size-6 text-ink-muted hover:text-ink"
          aria-label={`View specs for ${speakerName}`}
          title={`View specs for ${speakerName}`}
          data-testid="button-speaker-specs"
        >
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end" collisionPadding={12} aria-label={`Specifications for ${speakerName}`}
        className="flex max-h-[min(28rem,var(--radix-popover-content-available-height))] w-[min(20rem,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
          <span className={rowTitle}>{speakerName}</span>
          <Button type="button" variant="ghost" size="icon" className="relative size-6 text-ink-muted before:absolute before:-inset-1"
            data-tap="inline" tabIndex={0} aria-label={`Close specifications for ${speakerName}`} onClick={() => setOpen(false)}>
            <X aria-hidden />
          </Button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-3 py-2" role="region" aria-label="Speaker details" tabIndex={0}>
          {isPending ? (
            <div role="status" className="flex items-center justify-center gap-2 py-4 text-ink-muted">
              <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" /> Loading specifications…
            </div>
          ) : isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 py-1">
              Couldn’t load specifications.
              <Button type="button" variant="link" size="inline" tabIndex={0} onClick={() => void refetch()}>Retry</Button>
            </div>
          ) : (
            <div className="space-y-2">
              {(specs.series || specs.speakerType) && (
                <div className="flex flex-wrap items-center gap-2">
                  {specs.series && <Badge density="compact" wrap>{specs.series}</Badge>}
                  {specs.speakerType && <span className={rowMeta}>{specs.speakerType}</span>}
                </div>
              )}
              <dl className="divide-y divide-line">
                <SpecRow label="Power" value={specs.powerRaw || (specs.powerWatts ? `${specs.powerWatts}W` : null)} />
                <SpecRow label="Impedance" value={specs.impedanceRaw || (specs.impedanceOhms ? `${specs.impedanceOhms}Ω` : null)} />
                <SpecRow label="Sensitivity" value={specs.sensitivity} />
                <SpecRow label="Frequency response" value={specs.frequencyResponse} />
                <SpecRow label="Woofer" value={specs.woofer} />
                <SpecRow label="Tweeter" value={specs.tweeter} />
                <SpecRow label="Mounting" value={specs.mounting} />
                <SpecRow label="Outdoor" value={specs.outdoor} />
                <SpecRow label="Cutout" value={specs.cutout} />
                <SpecRow label="Mounting depth" value={specs.mountingDepth} />
                <SpecRow label="Dimensions" value={specs.dimensions} />
              </dl>
              {specs.hasHiZ && !!specs.hiZTaps?.length && (
                <div className="space-y-1">
                  <p className={rowMeta}>Hi-Z taps</p>
                  <div className="flex flex-wrap gap-1.5">
                    {specs.hiZTaps.map((tap, i) => (
                      <Badge key={i} density="compact" variant="secondary" wrap>{tap.wattage}W {tap.voltage}</Badge>
                    ))}
                  </div>
                </div>
              )}
              {specs.notes && (
                <div className="space-y-1">
                  <p className={rowMeta}>Notes</p>
                  <p className="text-xs">{specs.notes}</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {specs.hasLowZ && <Badge density="compact">Lo-Z</Badge>}
                {specs.hasHiZ && <Badge density="compact" variant="secondary">Hi-Z</Badge>}
                {specs.datasheetUrl && (
                  <Button asChild variant="link" size="inline" className="ml-auto">
                    <a href={specs.datasheetUrl} target="_blank" rel="noopener noreferrer" data-testid="link-datasheet">
                      <FileText aria-hidden /> View datasheet
                    </a>
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
