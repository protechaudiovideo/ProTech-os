import { LayoutRow } from '@/components/ui/layout-stack';
import { Table } from '@/components/ui/table';
import { useState, useEffect } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import { PowerGauge } from "./components/power-gauge";
import { AmplifierStatus } from "./components/status-badge";
import { loadColor } from "./lib/scale";


const cardStyle: React.CSSProperties = {
  background: "hsl(var(--card))",
  borderRadius: 4,
  border: "1px solid hsl(var(--foreground)/0.06)",
};

const cardHeaderStyle: React.CSSProperties = {
  borderBottom: "1px solid hsl(var(--foreground)/0.06)",
  background: "hsl(var(--muted))",
  padding: "10px 14px",
};

interface SharedData {
  name: string;
  config: {
    zones: Array<{
      name: string;
      speakerGroups: Array<{
        speakerId: string;
        speakerName?: string;
        model?: string;
        quantity: number;
        impedanceMode: string;
        tapWattage?: number | null;
      }>;
    }>;
  };
  ownerName: string;
  updatedAt: string;
}

/** Public, read-only view of a shared project (ORG-067). No login; recalculated through the share link. */
export default function SharedProject({ token }: { token: string }) {
  const [data, setData] = useState<SharedData | null>(null);
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [calculating, setCalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const res = await fetch(`/api/public/origin/shared/${token}`);
        if (!res.ok) {
          setError(res.status === 404 ? "This shared project was not found or the link has been revoked." : "Failed to load shared project.");
          return;
        }
        const shared: SharedData = await res.json();
        setData(shared);

        setCalculating(true);
        // The app posted the zones to its open calculate endpoint (price mode, no Dante). ProTech OS
        // recalculates on the server through the share link, with the builder's fields (A-ORG-11).
        const calcRes = await fetch(`/api/public/origin/shared/${token}/calculate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (calcRes.ok) {
          setResult(await calcRes.json());
        }
      } catch {
        setError("Failed to load shared project.");
      } finally {
        setLoading(false);
        setCalculating(false);
      }
    })();
  }, [token]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-[hsl(var(--muted-foreground)/0.85)]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center max-w-md mx-auto">
        <AlertCircle className="w-10 h-10 text-[hsl(var(--o-red))] mb-3" strokeWidth={1.5} />
        <p className="text-[hsl(var(--foreground))] text-[15px] font-semibold mb-1" data-testid="text-shared-not-found">Project Not Found</p>
        <p className="text-[hsl(var(--muted-foreground))] text-[13px]">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div>
        <div className="flex items-center gap-2 mb-1">
          <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider"
            style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.3)" }}>
            Shared
          </span>
          <span className="text-[11px] text-[hsl(var(--muted-foreground)/0.85)]">Read-only</span>
        </div>
        <h5 className="text-[hsl(var(--foreground))] text-[1.1rem] font-semibold" data-testid="text-shared-name">{data.name}</h5>
        <p className="text-[hsl(var(--muted-foreground))] text-[12px]">
          Shared by {data.ownerName} · Last updated {new Date(data.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </p>
      </div>

      <div style={cardStyle}>
        <div style={cardHeaderStyle}>
          <span className="text-[13px] font-semibold text-[hsl(var(--foreground))]">Zone Configuration</span>
        </div>
        <div className="p-4 space-y-3">
          {data.config.zones.map((zone, zi) => (
            <div key={zi} className="p-3 rounded" style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.05)" }}>
              <div className="text-[13px] font-semibold text-[hsl(var(--foreground))] mb-2">{zone.name}</div>
              {zone.speakerGroups.map((g, gi) => (
                <div key={gi} className="text-[12px] text-[hsl(var(--foreground)/0.8)]">
                  {g.quantity} × {g.model || g.speakerName || "Speaker"} ({g.impedanceMode === "hiZ" ? "Hi-Z" : "Lo-Z"})
                  {g.impedanceMode === "hiZ" && g.tapWattage && <span className="text-[hsl(var(--muted-foreground))]"> @ {g.tapWattage}W</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {calculating && (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-5 h-5 animate-spin text-[hsl(var(--muted-foreground)/0.85)] mr-2" />
          <span className="text-[13px] text-[hsl(var(--muted-foreground)/0.85)]">Generating rack preview...</span>
        </div>
      )}

      {!calculating && !result && <p role="status" className="p-3 text-sm text-muted-foreground">No amplifier calculation is available for this design.</p>}
      {result && (
        <div className="space-y-2.5 animate-fade-in" data-testid="panel-shared-rack">
          <div style={cardStyle}>
            <div className="flex items-center justify-between" style={cardHeaderStyle}>
              <span className="text-[13px] font-semibold text-[hsl(var(--foreground))]">System Rack</span>
              <div className="text-right">
                <span className="text-[12px] text-[hsl(var(--muted-foreground))]">
                  {result.totalAmplifiers} amplifier{result.totalAmplifiers !== 1 ? "s" : ""}
                </span>
                {result.totalCost != null && (
                  <span className="block text-[13px] font-bold text-[hsl(var(--primary))]">
                    ${result.totalCost.toLocaleString()}
                  </span>
                )}
              </div>
            </div>

            <div>
              {result.amplifierRack.map((rackAmp: any, idx: number) => (
                <div
                  key={idx}
                  className="p-4 space-y-3"
                  style={{ borderBottom: "1px solid hsl(var(--foreground)/0.08)" }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[13px] font-semibold text-[hsl(var(--foreground))] block">{rackAmp.amplifierName}</span>
                      <LayoutRow wrap={false}>
                        <span className="text-[11px] text-[hsl(var(--muted-foreground))] font-normal">Unit {idx + 1} of {result.totalAmplifiers}</span>
                        {rackAmp.totalCost != null && (
                          <span className="text-[11px] font-medium text-[hsl(var(--primary))]">${rackAmp.totalCost.toLocaleString()}</span>
                        )}
                        {rackAmp.amplifierDante && (
                          <span className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider"
                            style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.3)" }}>
                            Dante
                          </span>
                        )}
                      </LayoutRow>
                    </div>
                    <AmplifierStatus status={rackAmp.status} />
                  </div>

                  <PowerGauge percent={rackAmp.powerUtilizationPercent} />

                  <Table layout="embedded" density="inherit">
                    <thead>
                      <tr style={{ borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}>
                        <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5 px-0">Ch</th>
                        <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Zone</th>
                        <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Speaker</th>
                        <th className="text-left text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Mode</th>
                        <th className="text-right text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Load / Cap</th>
                        <th className="text-right text-[11px] font-normal text-[hsl(var(--muted-foreground)/0.9)] py-1.5">Util</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: rackAmp.totalChannels || rackAmp.channelAssignments.length }, (_, cidx) => {
                        const chNum = cidx + 1;
                        const ch = rackAmp.channelAssignments.find((a: any) => a.channelNumber === chNum);
                        const isBridgedSecond = rackAmp.channelAssignments.some((a: any) => (a.impedanceMode === "hiZ" || a.btlMode) && a.channelNumber === chNum - 1);
                        return (
                          <tr key={cidx} style={{ borderBottom: "1px solid hsl(var(--foreground)/0.04)" }}>
                            <td className="py-1.5 text-[12px] font-semibold text-[hsl(var(--foreground))]">{chNum}</td>
                            {ch ? (
                              <>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground))]">{ch.zoneName}</td>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--foreground)/0.8)]">
                                  {ch.speakerCount}x {ch.speakerName}
                                  {(ch.impedanceMode === "hiZ" || ch.btlMode) && <span className="text-[9px] text-[hsl(var(--o-orange))] ml-1">(CH{chNum}+ / CH{chNum + 1}-)</span>}
                                </td>
                                <td className="py-1.5 text-[12px]">
                                  <span className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wider"
                                    style={ch.btlMode
                                      ? { background: "hsl(var(--o-purple)/0.12)", color: "hsl(var(--o-purple))", border: "1px solid hsl(var(--o-purple)/0.25)" }
                                      : ch.impedanceMode === "hiZ"
                                      ? { background: "hsl(var(--o-orange)/0.12)", color: "hsl(var(--o-orange))", border: "1px solid hsl(var(--o-orange)/0.25)" }
                                      : { background: "hsl(var(--primary)/0.12)", color: "hsl(var(--primary))", border: "1px solid hsl(var(--primary)/0.25)" }
                                    }>
                                    {ch.btlMode ? "BTL" : ch.impedanceMode === "hiZ" ? "Hi-Z" : "Lo-Z"}
                                  </span>
                                </td>
                                <td className="py-1.5 text-right text-[11px]">
                                  <span className="text-[hsl(var(--muted-foreground))]">{ch.channelLoadWatts ?? "—"}W / {ch.ampChannelWatts ?? "—"}W</span>
                                </td>
                                <td className="py-1.5 text-right text-[12px]">
                                  <span className="font-semibold" style={{ color: loadColor(ch.utilizationPercent) }}>{ch.utilizationPercent}%</span>
                                </td>
                              </>
                            ) : isBridgedSecond ? (
                              <>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--o-orange))]" colSpan={5}>
                                  {(() => {
                                    const parentCh = rackAmp.channelAssignments.find((a: any) => a.channelNumber === chNum - 1);
                                    const isBtl = parentCh?.btlMode;
                                    return <span className="italic text-[10px]" style={isBtl ? { color: "hsl(var(--o-purple))" } : undefined}>Bridged with CH{chNum - 1} ({isBtl ? "BTL pair" : "Hi-Z pair"})</span>;
                                  })()}
                                </td>
                              </>
                            ) : (
                              <>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                <td className="py-1.5 text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                <td className="py-1.5 text-right text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                                <td className="py-1.5 text-right text-[12px] text-[hsl(var(--muted-foreground)/0.45)]">—</td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
