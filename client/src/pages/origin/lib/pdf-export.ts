// Branded A4 rack PDF (ORG-060), ported from protech-origin-calculator `web/lib/pdf-export.ts`.
// Given the rack as swapped on the cards (A-ORG-12, see effective-rack.ts).
import { jsPDF } from "jspdf";
import { loadStatus, LOAD_STATUS_LABEL } from "./scale";

interface ChannelAssignment {
  channelNumber: number;
  zoneName: string;
  speakerName: string;
  speakerCount: number;
  impedanceMode: string;
  btlMode?: boolean;
  channelLoadWatts?: number;
  ampChannelWatts?: number;
  utilizationPercent: number;
}

interface AmpCapacity {
  mode: string;
  wattsPerCh: number;
}

interface SpeakerSummary {
  name: string;
  qty: number;
  mode: string;
}

interface CalculationBreakdown {
  systemType: string;
  totalChannelsUsed: number;
  totalChannelsAvailable: number;
  ampCapacity?: AmpCapacity[];
  zones?: string[];
  speakerSummary?: SpeakerSummary[];
}

interface RackAmp {
  amplifierName: string;
  amplifierDante?: boolean;
  status: string;
  totalCost?: number;
  powerUtilizationPercent: number;
  totalChannels?: number;
  channelAssignments: ChannelAssignment[];
  calculationBreakdown?: CalculationBreakdown;
  danteWarning?: string;
}

interface ZoneDetail {
  zoneName: string;
  speakerGroups: Array<{
    speakerName: string;
    quantity: number;
    status: string;
  }>;
}

interface CalcResult {
  totalAmplifiers: number;
  totalCost?: number;
  amplifierRack: RackAmp[];
  zoneDetails?: ZoneDetail[];
}

const COLORS = {
  primary: [75, 140, 202] as [number, number, number],
  dark: [30, 30, 30] as [number, number, number],
  headerBg: [38, 38, 38] as [number, number, number],
  text: [51, 51, 51] as [number, number, number],
  textLight: [120, 120, 130] as [number, number, number],
  green: [40, 237, 54] as [number, number, number],
  orange: [245, 166, 35] as [number, number, number],
  red: [246, 26, 3] as [number, number, number],
  purple: [168, 85, 247] as [number, number, number],
  white: [255, 255, 255] as [number, number, number],
  border: [220, 220, 225] as [number, number, number],
  rowAlt: [245, 247, 250] as [number, number, number],
};

// D-13: the same scale as the screen and the engine (the app's PDF used > 95 / > 85 / >= 60 / >= 30
// with a "Safe" band). Colours follow the screen: red, orange, green, blue for oversized.
export function getUtilColor(percent: number): [number, number, number] {
  const status = loadStatus(percent);
  if (status === "risk") return COLORS.red;
  if (status === "high" || status === "aboveTarget") return COLORS.orange;
  if (status === "optimal") return COLORS.green;
  return COLORS.primary;
}

export function getUtilLabel(percent: number): string {
  return LOAD_STATUS_LABEL[loadStatus(percent)];
}

function getModeColor(ch: ChannelAssignment): [number, number, number] {
  if (ch.btlMode) return COLORS.purple;
  if (ch.impedanceMode === "hiZ") return COLORS.orange;
  return COLORS.primary;
}

function getModeLabel(ch: ChannelAssignment): string {
  if (ch.btlMode) return "BTL";
  if (ch.impedanceMode === "hiZ") return "Hi-Z";
  return "Lo-Z";
}

function loadLogoAsDataUrl(): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.src = "/origin/logo.svg";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const scale = 3;
      canvas.width = img.naturalWidth * scale;
      canvas.height = img.naturalHeight * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) { resolve(null); return; }
      ctx.fillStyle = "#1e1e1e";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(null);
    setTimeout(() => resolve(null), 3000);
  });
}

export async function generateRackPdf(result: CalcResult, projectName?: string) {
  const logoDataUrl = await loadLogoAsDataUrl();

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentW = pageW - margin * 2;
  let y = margin;

  let drawTableHeaderAfterBreak: (() => void) | null = null;

  function checkPageBreak(needed: number) {
    if (y + needed > pageH - 20) {
      doc.addPage();
      y = margin;
      if (drawTableHeaderAfterBreak) {
        drawTableHeaderAfterBreak();
      }
    }
  }

  function drawFooter(pageIndex: number) {
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.textLight);
    doc.text(
      `Page ${pageIndex}`,
      pageW / 2,
      pageH - 8,
      { align: "center" }
    );
    doc.text(
      "Origin Acoustics — ProA Speaker Calculator",
      margin,
      pageH - 8
    );
    doc.text(
      new Date().toLocaleDateString(),
      pageW - margin,
      pageH - 8,
      { align: "right" }
    );
  }

  doc.setFillColor(...COLORS.dark);
  doc.rect(0, 0, pageW, 32, "F");

  if (logoDataUrl) {
    doc.addImage(logoDataUrl, "PNG", margin, 5, 50, 16.7);
  } else {
    doc.setFontSize(18);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...COLORS.white);
    doc.text("ORIGIN ACOUSTICS", margin, 14);
  }

  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...COLORS.primary);
  doc.text("ProA Speaker Calculator — System Design", margin, 28);

  if (projectName) {
    doc.setTextColor(...COLORS.white);
    doc.setFontSize(9);
    doc.text(projectName, pageW - margin, 14, { align: "right" });
  }
  doc.setTextColor(...COLORS.white);
  doc.setFontSize(8);
  doc.text(new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }), pageW - margin, 22, { align: "right" });

  y = 40;

  doc.setFillColor(...COLORS.primary);
  doc.rect(margin, y, contentW, 16, "F");
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...COLORS.white);
  doc.text("SYSTEM SUMMARY", margin + 5, y + 6);

  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  const summaryItems: string[] = [
    `${result.totalAmplifiers} Amplifier${result.totalAmplifiers !== 1 ? "s" : ""}`,
  ];
  if (result.totalCost != null) {
    summaryItems.push(`Total Cost: $${result.totalCost.toLocaleString()}`);
  }
  const zoneCount = result.zoneDetails?.length || 0;
  if (zoneCount > 0) summaryItems.push(`${zoneCount} Zone${zoneCount !== 1 ? "s" : ""}`);

  doc.text(summaryItems.join("   |   "), margin + 5, y + 13);
  y += 22;

  const failedSpeakers = (result.zoneDetails || []).flatMap((z) =>
    (z.speakerGroups || [])
      .filter((s) => s.status === "error")
      .map((s) => ({ zone: z.zoneName, ...s }))
  );

  if (failedSpeakers.length > 0) {
    checkPageBreak(12 + failedSpeakers.length * 5);
    doc.setFillColor(255, 240, 240);
    doc.setDrawColor(...COLORS.red);
    const warningH = 8 + failedSpeakers.length * 5;
    doc.roundedRect(margin, y, contentW, warningH, 1, 1, "FD");
    doc.setFontSize(9);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...COLORS.red);
    doc.text("⚠ Unassigned Speakers", margin + 4, y + 5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    failedSpeakers.forEach((f: { quantity: number; speakerName: string; zone: string }, i: number) => {
      doc.setTextColor(...COLORS.text);
      doc.text(`${f.quantity}x ${f.speakerName} in ${f.zone}`, margin + 6, y + 10 + i * 5);
    });
    y += warningH + 4;
  }

  result.amplifierRack.forEach((amp, ampIdx) => {
    const channelCount = amp.totalChannels || amp.channelAssignments.length;
    const estimatedHeight = 45 + channelCount * 6 + (amp.calculationBreakdown ? 25 : 0);
    checkPageBreak(estimatedHeight);

    doc.setFillColor(...COLORS.headerBg);
    doc.roundedRect(margin, y, contentW, 12, 1, 1, "F");

    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...COLORS.white);
    doc.text(amp.amplifierName, margin + 4, y + 8);

    const unitLabel = `Unit ${ampIdx + 1} of ${result.totalAmplifiers}`;
    const badges: string[] = [unitLabel];
    if (amp.amplifierDante) badges.push("DANTE");
    if (amp.totalCost != null) badges.push(`$${amp.totalCost.toLocaleString()}`);

    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(180, 180, 190);
    doc.text(badges.join("  ·  "), pageW - margin - 4, y + 8, { align: "right" });

    y += 16;

    const utilColor = getUtilColor(amp.powerUtilizationPercent);
    const utilLabel = getUtilLabel(amp.powerUtilizationPercent);

    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...COLORS.textLight);
    doc.text("POWER UTILIZATION", margin + 4, y);
    doc.setTextColor(...utilColor);
    doc.setFont("helvetica", "bold");
    doc.text(
      `${amp.powerUtilizationPercent.toFixed(0)}% · ${utilLabel}`,
      pageW - margin - 4, y,
      { align: "right" }
    );

    y += 3;
    doc.setDrawColor(...COLORS.border);
    doc.setFillColor(235, 235, 240);
    doc.roundedRect(margin + 4, y, contentW - 8, 3, 1, 1, "FD");
    const barW = Math.min(amp.powerUtilizationPercent, 100) / 100 * (contentW - 8);
    if (barW > 0) {
      doc.setFillColor(...utilColor);
      doc.roundedRect(margin + 4, y, barW, 3, 1, 1, "F");
    }
    y += 7;

    if (amp.calculationBreakdown) {
      const bd = amp.calculationBreakdown;
      doc.setFillColor(...COLORS.rowAlt);
      doc.rect(margin + 4, y, contentW - 8, 18, "F");

      doc.setFontSize(7);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...COLORS.textLight);
      doc.text("DETAILS", margin + 6, y + 4);

      doc.setFontSize(8);
      doc.setTextColor(...COLORS.text);
      let detailY = y + 9;
      const col1X = margin + 6;
      const col2X = margin + contentW / 2;

      doc.text(`System: ${bd.systemType}`, col1X, detailY);
      doc.text(`Channels: ${bd.totalChannelsUsed} / ${bd.totalChannelsAvailable}`, col2X, detailY);
      detailY += 4.5;

      if (bd.ampCapacity && bd.ampCapacity.length > 0) {
        const capStr = bd.ampCapacity.map(c => `${c.mode}: ${c.wattsPerCh}W/ch`).join("  ·  ");
        doc.text(capStr, col1X, detailY);
      }
      if (bd.zones && bd.zones.length > 1) {
        doc.text(`Zones: ${bd.zones.join(", ")}`, col2X, detailY);
      }

      y += 22;
    }

    const colWidths = [10, 28, 50, 18, 38, 18];
    const headers = ["Ch", "Zone", "Speaker", "Mode", "Load / Cap", "Util"];
    const tableX = margin + 4;
    const tableW = contentW - 8;

    function drawChannelTableHeader() {
      doc.setFillColor(...COLORS.primary);
      doc.rect(tableX, y, tableW, 6, "F");
      doc.setFontSize(7);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...COLORS.white);

      let hx = tableX + 2;
      headers.forEach((h, i) => {
        const align: "left" | "right" = i >= 4 ? "right" : "left";
        const xPos = align === "right" ? hx + colWidths[i] - 2 : hx;
        doc.text(h, xPos, y + 4, { align });
        hx += colWidths[i];
      });
      y += 7;
    }

    drawTableHeaderAfterBreak = () => {
      doc.setFontSize(8);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...COLORS.textLight);
      doc.text(`${amp.amplifierName} (cont.)`, margin + 4, y);
      y += 5;
      drawChannelTableHeader();
    };

    drawChannelTableHeader();

    const totalCh = amp.totalChannels || amp.channelAssignments.length;
    for (let cidx = 0; cidx < totalCh; cidx++) {
      checkPageBreak(6);
      const chNum = cidx + 1;
      const ch = amp.channelAssignments.find(a => a.channelNumber === chNum);
      const isBridgedSecond = amp.channelAssignments.some(
        a => (a.impedanceMode === "hiZ" || a.btlMode) && a.channelNumber === chNum - 1
      );

      if (cidx % 2 === 0) {
        doc.setFillColor(...COLORS.rowAlt);
        doc.rect(tableX, y - 1, tableW, 5.5, "F");
      }

      doc.setFontSize(8);
      let cx = tableX + 2;

      doc.setFont("helvetica", "bold");
      doc.setTextColor(...COLORS.text);
      doc.text(String(chNum), cx, y + 3);
      cx += colWidths[0];

      if (ch) {
        doc.setFont("helvetica", "normal");
        doc.setTextColor(...COLORS.textLight);
        doc.text(ch.zoneName.substring(0, 16), cx, y + 3);
        cx += colWidths[1];

        doc.setTextColor(...COLORS.text);
        const spkText = `${ch.speakerCount}x ${ch.speakerName}`;
        doc.text(spkText.substring(0, 30), cx, y + 3);
        cx += colWidths[2];

        const modeColor = getModeColor(ch);
        const modeLabel = getModeLabel(ch);
        doc.setTextColor(...modeColor);
        doc.setFont("helvetica", "bold");
        doc.text(modeLabel, cx, y + 3);
        cx += colWidths[3];

        doc.setFont("helvetica", "normal");
        doc.setTextColor(...COLORS.textLight);
        const loadCap = `${ch.channelLoadWatts ?? "—"}W / ${ch.ampChannelWatts ?? "—"}W`;
        doc.text(loadCap, cx + colWidths[4] - 2, y + 3, { align: "right" });
        cx += colWidths[4];

        const uColor = getUtilColor(ch.utilizationPercent);
        doc.setTextColor(...uColor);
        doc.setFont("helvetica", "bold");
        doc.text(`${ch.utilizationPercent}%`, cx + colWidths[5] - 2, y + 3, { align: "right" });
      } else if (isBridgedSecond) {
        doc.setFont("helvetica", "italic");
        const parentCh = amp.channelAssignments.find(a => a.channelNumber === chNum - 1);
        const isBtl = parentCh?.btlMode;
        doc.setTextColor(...(isBtl ? COLORS.purple : COLORS.orange));
        doc.text(
          `Bridged with CH${chNum - 1} (${isBtl ? "BTL pair" : "Hi-Z pair"})`,
          cx, y + 3
        );
      } else {
        doc.setFont("helvetica", "normal");
        doc.setTextColor(200, 200, 200);
        doc.text("—", cx, y + 3);
      }

      y += 5.5;
    }

    drawTableHeaderAfterBreak = null;
    y += 6;

    doc.setDrawColor(...COLORS.border);
    doc.line(margin, y - 3, pageW - margin, y - 3);
  });

  if (result.zoneDetails && result.zoneDetails.length > 0) {
    checkPageBreak(20 + result.zoneDetails.length * 12);

    doc.setFillColor(...COLORS.primary);
    doc.rect(margin, y, contentW, 8, "F");
    doc.setFontSize(9);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...COLORS.white);
    doc.text("ZONE BREAKDOWN", margin + 4, y + 5.5);
    y += 12;

    result.zoneDetails.forEach((zone) => {
      checkPageBreak(10 + zone.speakerGroups.length * 5);

      doc.setFontSize(9);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...COLORS.text);
      doc.text(zone.zoneName, margin + 4, y);
      y += 4;

      zone.speakerGroups.forEach((sg) => {
        doc.setFontSize(8);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(...COLORS.textLight);
        const statusIcon = sg.status === "error" ? "✗" : "✓";
        const statusColor: [number, number, number] = sg.status === "error" ? COLORS.red : COLORS.green;
        doc.setTextColor(...statusColor);
        doc.text(statusIcon, margin + 6, y);
        doc.setTextColor(...COLORS.text);
        doc.text(`${sg.quantity}x ${sg.speakerName}`, margin + 10, y);
        y += 4.5;
      });

      y += 3;
    });
  }

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    drawFooter(i);
  }

  const fileName = projectName
    ? `${projectName.replace(/[^a-zA-Z0-9-_ ]/g, "").replace(/\s+/g, "_")}_rack.pdf`
    : "speaker_rack_design.pdf";

  doc.save(fileName);
}
