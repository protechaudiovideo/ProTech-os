import { useState, useEffect, useRef } from "react";
import { Info, X, Loader2, FileText } from "lucide-react";

const API_BASE = "";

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

function SpecRow({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="flex justify-between gap-3 py-1.5" style={{ borderBottom: "1px solid hsl(var(--foreground)/0.04)" }}>
      <span className="text-[11px] text-[hsl(var(--muted-foreground)/0.9)] shrink-0">{label}</span>
      <span className="text-[12px] text-[hsl(var(--foreground)/0.85)] text-right">{value}</span>
    </div>
  );
}

export function SpeakerSpecsPopover({ speakerId, speakerName }: { speakerId: string; speakerName: string }) {
  const [open, setOpen] = useState(false);
  const [specs, setSpecs] = useState<SpeakerSpecs | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const handleOpen = async () => {
    setOpen(true);
    if (specs) return;
    setLoading(true);
    setError(false);
    try {
      const res = await fetch(`/api/origin/speakers/${speakerId}/specs`, { credentials: "same-origin" });
      if (res.ok) {
        setSpecs(await res.json());
      } else {
        setError(true);
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div ref={ref} className="relative inline-flex">
      <button
        type="button"
        onClick={handleOpen}
        className="p-1 rounded text-[hsl(var(--muted-foreground)/0.7)] hover:text-[hsl(var(--primary))] transition-colors"
        title={`View specs for ${speakerName}`}
        data-testid="button-speaker-specs"
      >
        <Info className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div
          className="absolute z-[60] rounded shadow-xl overflow-hidden"
          style={{
            background: "hsl(var(--card))",
            border: "1px solid hsl(var(--foreground)/0.12)",
            width: 320,
            right: 0,
            top: "100%",
            marginTop: 4,
          }}
        >
          <div
            className="flex items-center justify-between px-3 py-2.5"
            style={{ background: "hsl(var(--muted))", borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}
          >
            <span className="text-[13px] font-semibold text-[hsl(var(--foreground))] truncate pr-2">{speakerName}</span>
            <button type="button" aria-label={`Close specifications for ${speakerName}`} onClick={() => setOpen(false)} className="text-[hsl(var(--muted-foreground)/0.85)] hover:text-[hsl(var(--foreground))] shrink-0">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-3 max-h-[400px] overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="w-5 h-5 animate-spin text-[hsl(var(--muted-foreground)/0.85)]" />
              </div>
            ) : error ? (
              <p className="text-[12px] text-[hsl(var(--muted-foreground)/0.85)] text-center py-4">Failed to load specs.</p>
            ) : specs ? (
              <div>
                {specs.series && (
                  <div className="mb-2">
                    <span
                      className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider"
                      style={{ background: "hsl(var(--primary)/0.12)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.25)" }}
                    >
                      {specs.series}
                    </span>
                    {specs.speakerType && (
                      <span className="text-[11px] text-[hsl(var(--muted-foreground))] ml-2">{specs.speakerType}</span>
                    )}
                  </div>
                )}

                <div className="space-y-0">
                  <SpecRow label="Power" value={specs.powerRaw || (specs.powerWatts ? `${specs.powerWatts}W` : null)} />
                  <SpecRow label="Impedance" value={specs.impedanceRaw || (specs.impedanceOhms ? `${specs.impedanceOhms}Ω` : null)} />
                  <SpecRow label="Sensitivity" value={specs.sensitivity} />
                  <SpecRow label="Frequency Response" value={specs.frequencyResponse} />
                  <SpecRow label="Woofer" value={specs.woofer} />
                  <SpecRow label="Tweeter" value={specs.tweeter} />
                  <SpecRow label="Mounting" value={specs.mounting} />
                  <SpecRow label="Outdoor" value={specs.outdoor} />
                  <SpecRow label="Cutout" value={specs.cutout} />
                  <SpecRow label="Mounting Depth" value={specs.mountingDepth} />
                  <SpecRow label="Dimensions" value={specs.dimensions} />

                  {specs.hasHiZ && specs.hiZTaps && specs.hiZTaps.length > 0 && (
                    <div className="pt-2 mt-1" style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}>
                      <span className="text-xs text-[hsl(var(--muted-foreground)/0.9)] block mb-1">Hi-Z Taps</span>
                      <div className="flex flex-wrap gap-1.5">
                        {specs.hiZTaps.map((tap, i) => (
                          <span
                            key={i}
                            className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium"
                            style={{ background: "hsl(var(--o-orange)/0.1)", color: "hsl(var(--o-orange))", border: "1px solid hsl(var(--o-orange)/0.2)" }}
                          >
                            {tap.wattage}W {tap.voltage}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {specs.notes && (
                    <div className="pt-2 mt-1" style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}>
                      <span className="text-xs text-[hsl(var(--muted-foreground)/0.9)] block mb-1">Notes</span>
                      <p className="text-[11px] text-[hsl(var(--muted-foreground))]">{specs.notes}</p>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between mt-3">
                  <span className="text-[hsl(var(--muted-foreground)/0.7)]">
                    {specs.hasLowZ && <span className="inline-flex px-1.5 py-0.5 rounded mr-1" style={{ background: "hsl(var(--primary)/0.12)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.25)", fontSize: 9, fontWeight: 600 }}>Lo-Z</span>}
                    {specs.hasHiZ && <span className="inline-flex px-1.5 py-0.5 rounded" style={{ background: "hsl(var(--o-orange)/0.12)", color: "hsl(var(--o-orange))", border: "1px solid hsl(var(--o-orange)/0.25)", fontSize: 9, fontWeight: 600 }}>Hi-Z</span>}
                  </span>
                  {specs.datasheetUrl && (
                    <a
                      href={`${API_BASE}${specs.datasheetUrl}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="link-datasheet"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors hover:bg-[hsl(var(--primary))]/20"
                      style={{ color: "hsl(var(--primary))" }}
                    >
                      <FileText className="w-3 h-3" />
                      View Datasheet
                    </a>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
