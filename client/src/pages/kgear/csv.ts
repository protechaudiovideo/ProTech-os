// KGR-022: "Export Configuration (CSV)", the KGEAR app's exportProjectCsv (web/pages/calculator.tsx:70-166)
// split in two so the text can be tested: buildProjectCsv makes the file, downloadProjectCsv saves it.
import { statusLabels, type ProjectResult } from './kgear-data';

function escCsv(val: string | number): string {
  const s = String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildProjectCsv(
  result: ProjectResult,
  applicationTypes: Record<string, { label: string }>,
  now: Date = new Date(),
): string {
  const rows: string[] = [];
  const row = (...cols: (string | number)[]) => rows.push(cols.map(escCsv).join(","));
  const ss = result.systemSummary;

  row("KGEAR Speaker Calculator — Project Configuration");
  row(`Generated ${now.toLocaleDateString()}`);
  rows.push("");

  row("SYSTEM SUMMARY");
  row("Total Zones", ss.totalZones);
  row("Total Speakers", ss.totalSpeakers);
  row("Total Amplifiers", ss.totalAmps);
  row("Total System Power (W)", ss.totalSystemPower);
  row("Channels Used / Available", `${ss.totalChannelsUsed} / ${ss.totalChannelsAvailable}`);
  row("Channel Utilization", `${ss.channelUtilization}%`);
  rows.push("");

  row("ZONE BREAKDOWN");
  row("Zone", "Application Type", "Speaker", "Qty", "Speaker Rated (W)", "Impedance (Ω)", "Amplifier", "Amp W/Channel", "Channels Used", "Speakers/Channel", "W/Speaker", "Power Ratio", "Status");
  for (const zone of result.zones) {
    const appLabel = applicationTypes[zone.appType]?.label ?? zone.appType;
    for (const g of zone.groups) {
      row(
        zone.name,
        appLabel,
        g.speakerName,
        g.count,
        g.speakerRatedPower,
        g.impedanceSetting,
        g.ampName,
        g.ampPowerPerChannel,
        g.channelsNeeded,
        g.perChannel,
        g.powerPerSpeaker,
        `${Math.round(g.powerRatio * 100)}%`,
        statusLabels[g.status],
      );
    }
  }
  rows.push("");

  row("AMPLIFIER RACK");
  row("Amp #", "Amplifier", "W/Channel", "Total Power (W)", "Channels Used", "Total Channels", "Zone", "Speaker", "Speaker Qty", "Channels");
  for (const unit of result.ampUnits) {
    const totalPower = unit.ampPowerPerChannel * unit.totalChannels;
    for (const a of unit.assignments) {
      row(
        unit.unitIndex,
        unit.ampName,
        unit.ampPowerPerChannel,
        totalPower,
        unit.usedChannels,
        unit.totalChannels,
        a.zoneName,
        a.speakerName,
        a.speakerCount,
        a.channelsUsed,
      );
    }
  }
  rows.push("");

  row("SHOPPING LIST");
  row("Item", "Quantity", "Power/Channel (W)", "Specs");
  for (const s of result.ampSummary) {
    row(s.ampName, s.quantity, s.powerPerChannel, s.specs);
  }

  if (result.warnings.length > 0) {
    rows.push("");
    row("WARNINGS");
    row("Zone", "Speaker", "Qty", "Reason");
    for (const w of result.warnings) {
      row(w.zoneName, w.speakerName, w.count, w.reason);
    }
  }

  return rows.join("\n");
}

export function downloadProjectCsv(
  result: ProjectResult,
  applicationTypes: Record<string, { label: string }>,
) {
  const blob = new Blob([buildProjectCsv(result, applicationTypes)], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `kgear-config-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
