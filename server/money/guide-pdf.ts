// The web page and printable PDF consume exactly the same allowlisted content.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Response } from 'express';
import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { guideTopics, type OwnerGuide } from '@shared/service-guide';

let logoBytes: Promise<Buffer | null> | undefined;
const logo = () =>
  (logoBytes ??= readFile(path.join(process.cwd(), 'server/assets/rackbuilder/protech-logo.png')).catch(() => null));
const date = (v: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(v + 'T12:00Z'),
  );
type Line = { label: string; detail?: string; link?: string };
type Section = { title: string; lines: Line[] };

function sections(g: OwnerGuide): Section[] {
  const support: Line[] = [];
  if (g.contact) {
    const phone = g.contact.phone;
    support.push({
      label: 'ProVision · 24/7 support',
      detail: `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}`,
      link: 'tel:+1' + phone,
    });
    if (g.contact.requestUrl)
      support.push({ label: 'Request service', detail: g.contact.requestUrl, link: g.contact.requestUrl });
  } else
    support.push({
      label: 'Contact ProTech Audio & Video for support',
      detail: 'Ask us to confirm the current support number for your home.',
    });
  support.push({
    label: 'When you call',
    detail: 'Tell us the room, the equipment and what you tried. Keep sign-in details private.',
  });
  support.push(
    g.coverage
      ? {
          label: `${g.coverage.tier} coverage through ${date(g.coverage.through)}`,
          detail: 'Your signed agreement describes the work included. Confirm coverage before scheduling a visit.',
        }
      : { label: 'Service coverage', detail: 'Please confirm what is included before scheduling work.' },
  );
  const instructions = Array.from(new Set(g.equipment.map((e) => e.topic))).map((topic) => {
    const task = guideTopics[topic];
    return { label: task.title, detail: task.use + ' ' + task.help };
  });
  const training: Line[] = [];
  if (g.trainedOn) training.push({ label: 'Training', detail: date(g.trainedOn) });
  if (g.demonstratedOn)
    training.push({
      label: `Practiced on ${date(g.demonstratedOn)}`,
      detail: g.demonstrated.map((t) => guideTopics[t].title).join(' · '),
    });
  const rooms = new Map<string, Line[]>();
  for (const e of g.equipment) {
    const lines = rooms.get(e.location) ?? [];
    lines.push({
      label: [e.name, e.model].filter(Boolean).join(' · '),
      detail: e.warrantyUntil ? `Warranty through ${date(e.warrantyUntil)}` : 'Ask us to confirm warranty details.',
    });
    if (e.manualUrl) lines.push({ label: 'Equipment guide', detail: e.manualUrl, link: e.manualUrl });
    rooms.set(e.location, lines);
  }
  return [
    { title: 'Getting help', lines: support },
    {
      title: 'Everyday use and troubleshooting',
      lines: instructions.length ? instructions : [{ label: 'No installed equipment confirmed yet.' }],
    },
    ...(training.length ? [{ title: 'Your walkthrough', lines: training }] : []),
    ...Array.from(rooms, ([title, lines]) => ({ title, lines })),
  ];
}

function esc(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function serveGuideWeb(res: Response, g: OwnerGuide, pdfPath: 'guide.pdf' | 'print') {
  const image = await logo();
  const content = sections(g)
    .map(
      (section) => `<section><h2>${esc(section.title)}</h2>
    ${section.lines.map((l) => `<div><h3>${esc(l.label)}</h3>${l.detail ? (l.link ? `<a rel="noreferrer" href="${esc(l.link)}">${esc(l.detail)}</a>` : `<p>${esc(l.detail)}</p>`) : ''}</div>`).join('')}
  </section>`,
    )
    .join('');
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  });
  res.type('html')
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Your system guide · ProTech Audio &amp; Video</title>
  <meta name="viewport" content="width=device-width,initial-scale=1"><style>
  *{box-sizing:border-box}body{color:#19212a;background:#f5f6f8;font:16px/1.5 system-ui,sans-serif;margin:0;overflow-wrap:anywhere}
  main{max-width:760px;margin:auto;padding:24px 16px 48px}header{display:flex;align-items:center;justify-content:space-between;gap:16px}
  header img{max-width:44%;max-height:46px}a{color:#0a639f;display:inline-flex;min-height:44px;align-items:center;overflow-wrap:anywhere}
  header a{background:#0a6fbe;color:white;border-radius:12px;padding:8px 16px;font-weight:600;text-decoration:none}
  section{background:white;border:1px solid #dfe3e8;border-radius:12px;padding:18px;margin-top:18px}
  h1,h2,h3,p{margin:0}h1{margin-top:24px;font-size:28px}h2{font-size:20px;padding-bottom:4px}h3{font-size:16px}
  div{padding:12px 0;break-inside:avoid}div+div{border-top:1px solid #dfe3e8}div:last-child{padding-bottom:0}
  p{color:#465467}section a{max-width:100%}h2{break-after:avoid}
  @media print{body{background:white;font-size:11pt}section,main{padding:0;border:none}header a{display:none}a{color:inherit;min-height:0}}
  </style></head><body><main><header>${image ? `<img alt="ProTech Audio &amp; Video" src="data:image/png;base64,${image.toString('base64')}">` : 'ProTech Audio &amp; Video'}
  <a href="${pdfPath}">Open PDF</a></header><h1>Your system guide</h1><p>${esc(g.customer)} · ${date(g.madeOn)}</p>${content}</main></body></html>`);
}

const W = 612,
  H = 792,
  M = 46;
const ink = rgb(0.1, 0.13, 0.16),
  muted = rgb(0.27, 0.33, 0.4),
  brand = rgb(0.04, 0.39, 0.62),
  rule = rgb(0.84, 0.87, 0.9);
const safe = (v: string) =>
  v
    .replace(/[‐-―]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
function wrap(font: PDFFont, text: string, size: number, width: number) {
  const lines: string[] = [];
  let line = '';
  for (let word of safe(text).split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (font.widthOfTextAtSize(line + char, size) > width) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function renderClientGuidePdf(g: OwnerGuide): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Your system guide');
  pdf.setAuthor('ProTech Audio & Video');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage([W, H]),
    y = H - M;
  const need = (height: number) => {
    if (y - height < M) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  function paragraph(value: string, size = 11, font = regular, color = ink, link?: string) {
    for (const line of wrap(font, value, size, W - 2 * M)) {
      need(size + 5);
      page.drawText(line, { x: M, y, size, font, color });
      if (link) {
        const ref = pdf.context.register(
          pdf.context.obj({
            Type: 'Annot',
            Subtype: 'Link',
            Rect: [M, y - 3, M + font.widthOfTextAtSize(line, size), y + size],
            Border: [0, 0, 0],
            A: { Type: 'Action', S: 'URI', URI: PDFString.of(link) },
          }),
        );
        page.node.addAnnot(ref);
      }
      y -= size + 5;
    }
  }
  const bytes = await logo();
  if (bytes) {
    const image = await pdf.embedPng(bytes);
    const dims = image.scaleToFit(146, 44);
    page.drawImage(image, { x: M, y: y - dims.height, ...dims });
  } else paragraph('ProTech Audio & Video', 13, bold);
  page.drawText('Your system guide', {
    x: W - M - bold.widthOfTextAtSize('Your system guide', 20),
    y: y - 20,
    font: bold,
    size: 20,
    color: ink,
  });
  y -= 60;
  paragraph(`${g.customer} · ${date(g.madeOn)}`, 12, regular, muted);
  for (const section of sections(g)) {
    need(92);
    y -= 16;
    paragraph(section.title, 15, bold);
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.9, color: rule });
    y -= 18;
    for (const l of section.lines) {
      need(
        16 * wrap(bold, l.label, 11, W - 2 * M).length +
          (l.detail ? 16 * wrap(regular, l.detail, 11, W - 2 * M).length : 0) +
          8,
      );
      paragraph(l.label, 11, bold);
      if (l.detail) paragraph(l.detail, 11, regular, l.link ? brand : muted, l.link);
      y -= 8;
    }
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    p.drawText(`ProTech Audio & Video · page ${i + 1} of ${pages.length}`, {
      x: M,
      y: 24,
      font: regular,
      color: muted,
      size: 9,
    }),
  );
  return pdf.save();
}

export async function serveGuidePdf(res: Response, g: OwnerGuide) {
  const pdf = await renderClientGuidePdf(g);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline; filename="System guide.pdf"',
    'Cache-Control': 'no-store',
  });
  res.send(Buffer.from(pdf));
}
