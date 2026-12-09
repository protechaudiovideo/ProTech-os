// Sign files, ported from protech-sign `lib/sign-files.ts`: write-once storage, PDF preparation
// (SGN-008), signature images (SGN-025), the final signed PDF (SGN-028) and the certificate (SGN-029).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, degrees, rgb, type PDFFont } from 'pdf-lib';
import { signAudit, signFields, signRecipients } from '@shared/schema';
import { getStorage } from '../platform/files';
import { HttpError } from '../lib/http';
import { hash, newId, type Conn, type Doc, type FieldData } from './core';

export const MAX_UPLOAD = 20 * 1024 * 1024; // 20 MB, as in the Replit app

const CONTENT_TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** Stores bytes under a new key; storage refuses to overwrite ("never overwrite finalized PDFs"). */
export async function storeFile(bytes: Uint8Array, extension = 'pdf') {
  const key = `sign/agreements/${newId()}.${extension}`;
  await getStorage().put(key, Buffer.from(bytes), CONTENT_TYPES[extension] ?? 'application/octet-stream');
  return key;
}

export async function fileBytes(key: string, max = 30 * 1024 * 1024) {
  const bytes = await getStorage().get(key);
  // A-SGN-20: a missing file is a clear error, not a crash.
  if (!bytes) throw new HttpError(404, 'File not found in storage.');
  if (bytes.length > max) throw new HttpError(413, 'File exceeds size limit.');
  return bytes;
}

/**
 * Checks and flattens an uploaded PDF (SGN-008). Word files need a converter Vercel can't run
 * (A-SGN-09, waiting on Ben), so for now they get a clear "export as PDF" message.
 */
export async function prepareFile(bytes: Buffer, name: string) {
  if (name.toLowerCase().endsWith('.docx')) {
    throw new HttpError(422, 'Word files can’t be converted here yet. Export this document as a PDF and upload it instead.');
  }
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new HttpError(400, 'The uploaded file is not a PDF.');
  const damaged = () => new HttpError(400, 'Cannot read this PDF. Password-protected or damaged PDFs are not supported.');
  let source: PDFDocument;
  let pages: ReturnType<PDFDocument['getPages']>;
  try {
    source = await PDFDocument.load(bytes);
    // pdf-lib can load some damaged files and only fail when reading their pages: still "damaged", not a 500.
    pages = source.getPages();
  } catch {
    throw damaged();
  }
  if (pages.length < 1 || pages.length > 100) throw new HttpError(400, 'Documents must contain 1–100 pages.');
  // Copy visual page content only: no interactive forms, scripts, attachments or actions.
  // Normalize rotation/crop before placement so browser and final PDF coordinates agree.
  const output = await PDFDocument.create();
  for (const page of pages) {
    let crop: ReturnType<typeof page.getCropBox>;
    try { crop = page.getCropBox(); } catch { throw damaged(); }
    const w = crop.width;
    const h = crop.height;
    if (w <= 0 || h <= 0 || w > 14400 || h > 14400) throw new HttpError(400, 'Unsupported PDF page dimensions.');
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const swapped = rotation === 90 || rotation === 270;
    // A page with no content stream is a valid blank page: pdf-lib can't embed it, so add an empty page.
    if (!page.node.Contents()) {
      output.addPage(swapped ? [h, w] : [w, h]);
      continue;
    }
    const embedded = await output.embedPage(page, { left: crop.x, bottom: crop.y, right: crop.x + w, top: crop.y + h }).catch(() => { throw damaged(); });
    const target = output.addPage(swapped ? [h, w] : [w, h]);
    const pos = rotation === 90 ? { x: 0, y: w } : rotation === 180 ? { x: w, y: h } : rotation === 270 ? { x: h, y: 0 } : { x: 0, y: 0 };
    target.drawPage(embedded, { ...pos, width: w, height: h, rotate: degrees(-rotation) });
  }
  return { bytes: await output.save(), pageCount: output.getPageCount() };
}

/** Checks a drawn or typed signature PNG and stores it; returns its key and hash (A-SGN-05). */
export async function signatureFile(value: string) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/.test(value)) throw new HttpError(400, 'Signatures must be PNG images.');
  const bytes = Buffer.from(value.split(',')[1]!, 'base64');
  if (bytes.length > 150_000 || bytes.length < 32 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new HttpError(400, 'Invalid signature image.');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 2048) throw new HttpError(400, 'Signature dimensions are too large.');
  return { key: await storeFile(bytes, 'png'), hash: hash(bytes) };
}

const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, ' ');
let fontBytes: Buffer | undefined;
async function embedFont(pdf: PDFDocument): Promise<PDFFont> {
  pdf.registerFontkit(fontkit);
  fontBytes ??= await readFile(path.join(process.cwd(), 'server/assets/sign/DejaVuSans.ttf'));
  return pdf.embedFont(fontBytes, { subset: true });
}

export async function finalizePdf(c: Conn, d: Doc) {
  const original = await fileBytes(d.preparedKey);
  if (hash(original) !== d.preparedHash) throw new HttpError(409, 'Prepared document integrity check failed.');
  const pdf = await PDFDocument.load(original);
  const font = await embedFont(pdf);
  const fields = await c.select().from(signFields).where(eq(signFields.documentId, d.id));
  for (const field of fields) {
    if (!field.value || field.value === 'false') continue;
    const f = field.data as FieldData;
    const page = pdf.getPage(f.page - 1);
    const w = page.getWidth();
    const h = page.getHeight();
    const x = f.x * w;
    const y = h - (f.y + f.height) * h;
    const bw = f.width * w;
    const bh = f.height * h;
    if (f.type === 'signature' || f.type === 'initials') {
      const png = await fileBytes(field.value, 150_000);
      if (field.valueHash && hash(png) !== field.valueHash) throw new HttpError(409, 'Signature image integrity check failed.');
      const image = await pdf.embedPng(png);
      const scale = Math.min(bw / image.width, bh / image.height);
      page.drawImage(image, { x, y: y + (bh - image.height * scale) / 2, width: image.width * scale, height: image.height * scale });
    } else {
      const text = printable(f.type === 'checkbox' ? 'X' : field.value);
      const size = Math.max(4, Math.min(12, bh * 0.6, bw / Math.max(font.widthOfTextAtSize(text, 1), 1)));
      page.drawText(text, { x: x + 1, y: y + (bh - size) / 2, size, font, color: rgb(0.08, 0.12, 0.16) });
    }
  }
  pdf.setTitle(d.title);
  pdf.setProducer('ProTech Sign');
  const bytes = await pdf.save();
  return { finalHash: hash(bytes), finalKey: await storeFile(bytes) };
}

export async function certificate(c: Conn, d: Doc, finalHash: string, completedAt: string) {
  const events = await c.select().from(signAudit).where(eq(signAudit.documentId, d.id)).orderBy(asc(signAudit.sequence));
  const recipients = await c.select().from(signRecipients).where(eq(signRecipients.documentId, d.id)).orderBy(asc(signRecipients.signingOrder));
  const pdf = await PDFDocument.create();
  const font = await embedFont(pdf);
  let page = pdf.addPage([612, 792]);
  let y = 745;
  const line = (text: string, size = 10) => {
    const chunks = printable(text).match(/.{1,92}/g) || [''];
    for (const chunk of chunks) {
      if (y < 45) {
        page = pdf.addPage([612, 792]);
        y = 745;
      }
      page.drawText(chunk, { x: 42, y, size, font });
      y -= size + 7;
    }
  };
  line('ProTech Sign — Completion Certificate', 20);
  line(`Document: ${d.title}`);
  line(`Identifier: ${d.id} | Version ${d.version}`);
  line(`Completed (UTC): ${completedAt}`);
  line(`Final PDF SHA-256: ${finalHash}`);
  line(`Original SHA-256: ${d.originalHash}`);
  line(`Prepared SHA-256: ${d.preparedHash}`);
  line('Recipients', 14);
  for (const r of recipients) line(`${r.name} <${r.email}> | signed ${r.signedAt?.toISOString() ?? ''}`);
  line('Audit events (UTC)', 14);
  for (const e of events) {
    line(`${e.createdAt.toISOString()} | ${e.action} | ${e.actor}`);
    line(`IP: ${e.ip || 'not recorded'} | Browser: ${e.userAgent || 'not recorded'}`, 8);
    if (e.detail) line(e.detail, 8);
    line(`Event SHA-256: ${e.eventHash}`, 8);
  }
  line('Attribution is based on email-link possession and, where enabled, an emailed code.', 9);
  line('This certificate does not independently verify identity or certify legal compliance.', 9);
  const bytes = await pdf.save();
  return { certificateKey: await storeFile(bytes), certificateHash: hash(bytes) };
}
