// The as-built and client guide (plan 5.3 closeout; MNY-074): one PDF made from the job, for the client: the
// ProTech logo, the client and address, the equipment installed (where, what, serial, MAC, IP), each rack (from the
// rack printouts' locked version: every device top to bottom), the logins summary (names and addresses only, unless
// the project manager chose to include usernames and passwords), and how to get service. Generated on demand;
// nothing is emailed from here. No prices.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';

const W = 612, H = 792, M = 48;
const ink = rgb(0.1, 0.1, 0.12), muted = rgb(0.45, 0.45, 0.5), rule = rgb(0.85, 0.85, 0.88);
const safe = (v: unknown) => String(v ?? '').replace(/[‐-―]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/×/g, 'x').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');

let logoBytes: Promise<Buffer | null> | undefined;
const logo = () => (logoBytes ??= readFile(path.join(process.cwd(), 'server/assets/rackbuilder/protech-logo.png')).catch(() => null));

export interface GuideInput {
  job: { name: string; customerName: string | null; address: string | null };
  madeOn: string;
  equipment: Array<{ location: string | null; name: string; brand: string | null; model: string | null; quantity: number; serial: string | null; mac: string | null; ip: string | null }>;
  racks: Array<{ name: string; size: string; devices: Array<{ u: number; name: string }> }>;
  logins: Array<{ label: string; kind: string; url: string | null; username?: string | null; password?: string | null }>;
  withSecrets: boolean;
  plan: { tier: string; renewalDate: string } | null;
}

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

export async function renderClientGuidePdf(g: GuideInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(safe(`System guide - ${g.job.name}`));
  pdf.setAuthor('ProTech Audio & Video');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logoImg: PDFImage | undefined;
  const bytes = await logo();
  if (bytes) logoImg = await pdf.embedPng(bytes).catch(() => undefined);

  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const need = (h: number) => { if (y - h < M) newPage(); };
  const text = (t: string, x: number, size = 10, font = regular, color = ink) => page.drawText(safe(t), { x, y, size, font, color });
  const para = (t: string, size = 10, font = regular, color = ink, x = M, width = W - 2 * M) => {
    for (const line of wrap(font, t, size, width)) { need(size + 4); text(line, x, size, font, color); y -= size + 4; }
  };
  const heading = (t: string) => {
    need(40); y -= 10;
    text(t, M, 14, bold); y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: rule }); y -= 16;
  };

  if (logoImg) {
    const dims = logoImg.scaleToFit(150, 44);
    page.drawImage(logoImg, { x: M, y: y - dims.height, width: dims.width, height: dims.height });
  }
  text('System guide', W - M - bold.widthOfTextAtSize('System guide', 20), 20, bold);
  y -= 60;
  para(g.job.customerName ?? g.job.name, 16, bold);
  if (g.job.address) para(g.job.address, 10, regular, muted);
  para(`${g.job.name} · ${g.madeOn}`, 10, regular, muted);
  y -= 6;
  para('This guide lists the equipment we installed, how your racks are laid out and the accounts your system uses. Keep it with your home documents.', 10);

  heading('Equipment installed');
  if (!g.equipment.length) para('No equipment is confirmed installed yet.', 10, regular, muted);
  let lastLoc: string | null | undefined;
  for (const e of g.equipment) {
    if (e.location !== lastLoc) { need(30); y -= 4; para(e.location || 'Other', 11, bold); lastLoc = e.location; }
    const title = `${e.quantity > 1 ? `${e.quantity} x ` : ''}${e.name}${[e.brand, e.model].filter(Boolean).length ? ` (${[e.brand, e.model].filter(Boolean).join(' ')})` : ''}`;
    para(title, 10, regular, ink, M + 10, W - 2 * M - 10);
    const ids = [e.serial ? `Serial ${e.serial}` : null, e.mac ? `MAC ${e.mac}` : null, e.ip ? `IP ${e.ip}` : null].filter(Boolean).join('   ');
    if (ids) para(ids, 8.5, regular, muted, M + 10, W - 2 * M - 10);
  }

  if (g.racks.length) {
    heading('Racks');
    for (const r of g.racks) {
      need(30);
      para(`${r.name} (${r.size})`, 11, bold);
      if (!r.devices.length) para('Empty.', 9, regular, muted, M + 10);
      for (const d of r.devices) para(`U${d.u}  ${d.name}`, 9.5, regular, ink, M + 10, W - 2 * M - 10);
      y -= 4;
    }
  }

  heading('Accounts and Wi-Fi');
  if (!g.logins.length) para('No accounts are recorded for this job.', 10, regular, muted);
  for (const l of g.logins) {
    para(`${l.label}${l.url ? ` - ${l.url}` : ''}`, 10, bold);
    if (g.withSecrets && (l.username || l.password)) para([l.username ? `User: ${l.username}` : null, l.password ? `Password: ${l.password}` : null].filter(Boolean).join('   '), 9.5, regular, ink, M + 10);
  }
  if (!g.withSecrets && g.logins.length) para('Usernames and passwords are not printed here. Ask us and we will share them with you securely.', 9, regular, muted);

  heading('Service');
  para(g.plan ? `You are on the ${g.plan.tier} service plan (renews ${g.plan.renewalDate}).` : 'Ask us about a ProTech service plan for your system.', 10);
  para('For help, contact ProTech Audio & Video. Tell us your name and what is not working; we will take it from there.', 10);

  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(safe(`ProTech Audio & Video · ${g.job.name} · page ${i + 1} of ${pages.length}`), { x: M, y: 24, size: 8, font: regular, color: muted }));
  return pdf.save();
}
