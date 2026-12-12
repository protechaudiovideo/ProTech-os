import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type PDFImage } from "pdf-lib";
import type { RackDoc } from "./version-policy";
import type { DeviceSnapshot } from "./snapshot-validation";
import type { Finding } from "./validation";

export type Audience = "client" | "technician";
export interface ExportRack {
  doc: RackDoc;
  snapshots: DeviceSnapshot[];
  findings: Finding[];
  version: number;
  createdAt: Date;
  approvedAt: Date | null;
  unverifiedDraft: boolean;
  approvedVersion: number | null;
  artwork?: Map<string, Uint8Array>;
}
export interface ExportProject {
  name: string;
  clientName: string;
  status: string;
  revision: number;
  notes: string;
  racks: ExportRack[];
}

// PDF standard fonts use WinAnsi; replace unsupported glyphs rather than crashing on a name.
const safe = (value: unknown) => String(value ?? "").replace(/[^\x20-\x7e\u00a0-\u00ff]/g, "?");
const spec = (n: number | null | undefined, unit = "") => n == null ? "Unknown" : `${n}${unit}`;
const date = (value: Date) => value.toISOString().slice(0, 10);
const sensitive = /(?:password|passwd|passphrase|secret|api[\s_-]*key|private[\s_-]*key|token|credential|bearer|authorization|access[\s_-]*key|pin\s*[:=]|login\s*[:=]|username\s*[:=]|ssid\s*[:=]|wifi\s*[:=]|https?:\/\/\S+:\S+@)/i;
const noteLines = (value: string) => sensitive.test(value) ? ["[Sensitive note redacted]"] : value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
// ProTech OS (D-41): the starter seed (seed.ts) files its provenance ("Unverified starter reference; ... Source: <url>")
// in the device notes. That is a library note, not an installer note, so it is never printed (the CHECK SPEC line
// already says the device is unverified). Other device notes stay on the technician copy (RCK-108).
const isLibraryNote = (line: string) => /^Unverified starter reference\b/i.test(line);
/** The rack's caution line: what is actually wrong, never "0 errors; 0 warnings" (D-41). */
export function rackNotice(rack: Pick<ExportRack, "doc" | "snapshots" | "findings" | "unverifiedDraft">): string | null {
  const errors = rack.findings.filter(f => f.severity === "error").length;
  const warnings = rack.findings.length - errors;
  const byId = new Map(rack.snapshots.map(s => [s.id, s]));
  const placed = rack.doc.devices.map(d => byId.get(d.modelId));
  const unresolved = placed.filter(s => !s || s.missing).length;
  const unverified = placed.filter(s => s && !s.missing && !s.verified).length;
  const counts = [errors ? plural(errors, "error") : "", warnings ? plural(warnings, "warning") : ""].filter(Boolean);
  if (rack.unverifiedDraft) {
    const reasons = [
      unverified ? `contains ${plural(unverified, "unverified device")}` : "",
      unresolved ? `contains ${plural(unresolved, "unresolved device")}` : "",
      ...counts,
    ].filter(Boolean);
    return `UNVERIFIED DRAFT: ${reasons.length ? reasons.join("; ") : "saved as a draft, not checked for approval"}. Verify before installation.`;
  }
  return counts.length ? `${counts.join("; ")}. Verify before installation.` : null;
}
const selectedStatus = (rack: ExportRack) =>
  rack.unverifiedDraft ? "Unverified draft - not approved"
    : rack.approvedAt ? "Approved version"
      : rack.approvedVersion != null && rack.version > rack.approvedVersion
        ? "As-built change - selected version not approved"
        : "Not approved";
const packageStatus = (racks: ExportRack[]) =>
  racks.every(r => selectedStatus(r) === "Approved version")
    ? "All selected versions approved"
    : racks.some(r => selectedStatus(r) === "Approved version")
      ? "Mixed approval - includes unapproved selected versions"
      : "Selected versions not approved";

export async function renderExportPdf(project: ExportProject, audience: Audience): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${safe(project.name)} - ${audience === "client" ? "Client" : "Technician"} rack elevations`);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.18, 0.25);
  const muted = rgb(0.37, 0.43, 0.49);
  const blue = rgb(0.06, 0.30, 0.52);
  const W = 612, H = 792, margin = 44;
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - margin;
  let first = true;
  let currentTitle = "Rack elevation package";
  let currentRack: ExportRack | undefined;
  const addPage = (title: string, rack?: ExportRack) => {
    if (first) first = false;
    else page = pdf.addPage([W, H]);
    y = H - margin;
    currentTitle = title;
    currentRack = rack;
    write(title, 17, true);
    write(`${project.name}  |  ${project.clientName}  |  ${audience === "client" ? "Client" : "Technician"} copy`, 9, false, muted);
    write(`Current project status (not selected-version approval): ${project.status}  |  Current project revision: ${project.revision}`, 9, false, muted);
    if (rack) {
      write(`Selected rack v${rack.version} saved ${date(rack.createdAt)}${rack.approvedAt ? `, approved ${date(rack.approvedAt)}` : ""}`, 9, false, muted);
      write(`Selected version status: ${selectedStatus(rack)}`, 9, true);
    } else write(`Package approval: ${packageStatus(project.racks)}`, 10, true);
    y -= 9;
  };
  const ensure = (needed: number, title: string, rack?: ExportRack) => { if (y - needed < 60) addPage(title, rack); };
  const write = (text: string, size = 10, heavy = false, color = ink, indent = 0) => {
    const font = heavy ? bold : regular;
    const maxWidth = W - margin * 2 - indent;
    let line = "";
    const output = (s: string) => {
      if (y - size < 55) addPage(`${currentTitle} (continued)`, currentRack);
      page.drawText(s || " ", { x: margin + indent, y, font, size, color });
      y -= size + 5;
    };
    for (const word of safe(text).split(/\s+/)) {
      if (!word) continue;
      // Long unbroken identifiers and notes are broken on character boundaries.
      for (const char of word) {
        if (font.widthOfTextAtSize(line + char, size) > maxWidth && line) { output(line); line = ""; }
        line += char;
      }
      if (font.widthOfTextAtSize(line + " ", size) > maxWidth) { output(line); line = ""; }
      else line += " ";
    }
    if (line.trim()) output(line.trimEnd());
  };
  const paragraphs = (lines: string[], title: string, rack?: ExportRack) => {
    for (const line of lines) {
      ensure(42, title, rack);
      write(line, 9);
    }
  };

  addPage("Rack elevation package");
  write(`${project.racks.length} selected rack${project.racks.length === 1 ? "" : "s"}`, 11, true, blue);
  write(`Package approval: ${packageStatus(project.racks)}`, 11, true);
  write("Elevations and equipment use immutable saved version specifications. Unknown values are not zero.", 9);
  if (audience === "technician" && project.notes.trim()) {
    y -= 10;
    write("Project notes (internal)", 11, true);
    paragraphs(noteLines(project.notes), "Project notes");
  }

  for (const rack of project.racks) {
    const { doc, snapshots } = rack;
    const byId = new Map(snapshots.map(s => [s.id, s]));
    // Split tall racks into legible 50U segments, highest segment first.
    for (let high = doc.rack.heightU; high > 0; high -= 50) {
      const low = Math.max(1, high - 49);
      addPage(`${doc.rack.name} - front elevation${low === 1 && high === doc.rack.heightU ? "" : ` (U${low}-${high})`}`, rack);
      write(`${doc.rack.heightU}U  |  ${doc.rack.depthIn}" deep  |  ${doc.rack.type} mount`, 10);
      const notice = rackNotice(rack);
      if (notice) write(notice, 9, true, rgb(0.60, 0.25, 0.08));
      y -= 7;
      const unitH = Math.min(11, (y - 100) / (high - low + 1));
      const left = margin + 34, width = 360, bottom = y - unitH * (high - low + 1);
      for (let u = high; u >= low; u--) {
        const rowY = bottom + (u - low) * unitH;
        page.drawRectangle({ x: left, y: rowY, width, height: unitH, borderColor: rgb(0.68, 0.73, 0.77), borderWidth: 0.4 });
        page.drawText(String(u), { x: margin, y: rowY + Math.max(1, (unitH - 7) / 2), font: regular, size: 7, color: muted });
      }
      for (const device of [...doc.devices].sort((a, b) => a.uBottom - b.uBottom)) {
        const snapshot = byId.get(device.modelId);
        const ru = snapshot?.ru ?? 1;
        const uStart = Math.max(low, device.uBottom);
        const uEnd = Math.min(high + 1, device.uBottom + Math.max(1, ru));
        if (uEnd <= uStart) continue;
        const h = (uEnd - uStart) * unitH;
        const dY = bottom + (uStart - low) * unitH;
        page.drawRectangle({ x: left + 2, y: dY + 1, width: width - 4, height: Math.max(1, h - 2), color: rgb(0.86, 0.91, 0.95), borderColor: blue, borderWidth: 0.7 });
        const img = rack.artwork?.get(device.modelId);
        let embedded: PDFImage | undefined;
        if (img) {
          try { embedded = await pdf.embedPng(img); } catch { /* Unreadable accepted image: use schematic label. */ }
        }
        if (embedded && h >= 16) {
          const scale = Math.min((h - 4) / embedded.height, 86 / embedded.width);
          page.drawImage(embedded, { x: left + 4, y: dY + (h - embedded.height * scale) / 2, width: embedded.width * scale, height: embedded.height * scale });
        }
        const labelX = left + (embedded && h >= 16 ? 94 : 7);
        let label = safe(`${device.name}  |  ${snapshot ? `${snapshot.manufacturer ?? ""} ${snapshot.model}`.trim() : "Unresolved model"}`);
        const available = left + width - 5 - labelX;
        while (label.length > 1 && regular.widthOfTextAtSize(label, 8) > available) label = label.slice(0, -1);
        page.drawText(label, { x: labelX, y: dY + Math.max(2, (h - 8) / 2), font: regular, size: 8, color: ink });
      }
      y = bottom - 18;
    }
    ensure(50, `${doc.rack.name} - equipment`, rack);
    write("Equipment schedule (captured at save)", 12, true, blue);
    const groups = new Map<string, { count: number; name: string; snap?: DeviceSnapshot; positions: number[] }>();
    for (const d of doc.devices) {
      const key = d.modelId + "|" + d.name;
      const group = groups.get(key) ?? { count: 0, name: d.name, snap: byId.get(d.modelId), positions: [] };
      group.count++; group.positions.push(d.uBottom); groups.set(key, group);
    }
    if (!groups.size) write("No equipment in this saved rack.", 9);
    for (const group of groups.values()) {
      const s = group.snap;
      ensure(105, `${doc.rack.name} - equipment (continued)`, rack);
      write(`${group.count} x ${group.name}  |  ${s ? `${s.manufacturer ?? ""} ${s.model}`.trim() : "Unresolved model"}  |  U${group.positions.sort((a,b) => b-a).join(", U")}`, 9, true);
      ensure(30, `${doc.rack.name} - equipment (continued)`, rack);
      write(`RU ${spec(s?.ru)}  |  Depth ${spec(s?.depthIn, " in")}  |  Power ${spec(s?.watts, " W")}  |  Weight ${spec(s?.weightLb, " lb")}  |  PoE draw ${spec(s?.poeDrawW, " W")}`, 8);
      if (!s || s.missing || !s.verified || s.archived || s.ru == null || s.watts == null || s.depthIn == null)
        write(`CHECK SPEC: ${!s || s.missing ? "missing snapshot; " : ""}${s?.archived ? "archived; " : ""}${s && !s.verified ? "unverified; " : ""}unknown fields must be checked.`, 8, true, rgb(0.6, 0.25, 0.08));
      if (audience === "technician" && s?.notes) paragraphs(noteLines(s.notes).filter(n => !isLibraryNote(n)).map(n => `Device note: ${n}`), `${doc.rack.name} - equipment (continued)`, rack);
      y -= 6;
    }
    if (rack.findings.length) {
      ensure(48, `${doc.rack.name} - validation (continued)`, rack);
      write("Saved validation findings", 11, true);
      paragraphs(rack.findings.map(f => `${f.severity.toUpperCase()}: ${f.message}`), `${doc.rack.name} - validation (continued)`, rack);
    }
  }
  pdf.getPages().forEach((p, i) => p.drawText(`Page ${i + 1} of ${pdf.getPageCount()}`, { x: W - 110, y: 25, size: 8, font: regular, color: muted }));
  return pdf.save();
}