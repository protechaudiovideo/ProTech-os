// Worker only. Read a bounded selection of already matched private manuals through
// Projects storage, never a URL provided by an editor, model or external website.
import { readFile } from 'node:fs/promises';
import { and, asc, inArray, sql } from 'drizzle-orm';
import type { EngineeringContext } from '@shared/engineering';
import { matchesManual } from '@shared/projects/catalog-manuals';
import { productManuals } from '@shared/schema/projects';
import type { Db } from '../db';
import { getStorage, MAX_UPLOAD_BYTES } from '../platform/files';
import { loadPdfParse } from '../platform/pdf-parse';
import { checkedLocalManual, manualLocation } from '../projects/mcp-files';
import { excerpt } from './sources';

const MAX_GUIDES = 3;
const MAX_PAGES = 12;
const MAX_MS = 7500;
const technical = /\b(?:vesa|clearance|dimensions?|capacity|maximum|minimum|backset|thickness|bore|supported|compatible|requires?|supports?|driver|control4|wiring|input|output|streaming|ohms?|impedance|power|weight)\b/i;

async function bytes(path: string) {
  const location = manualLocation(path);
  if (location.local) {
    const file = await checkedLocalManual(path);
    return file.size <= MAX_UPLOAD_BYTES ? readFile(file.path) : null;
  }
  if (!location.objectName) return null;
  const storage = getStorage();
  const key = 'projects/' + location.objectName;
  const size = await storage.size?.(key);
  return size && size <= MAX_UPLOAD_BYTES ? storage.get(key) : null;
}

async function sections(path: string, models: string[], deadline: number) {
  let parser: InstanceType<Awaited<ReturnType<typeof loadPdfParse>>['PDFParse']> | undefined;
  const work = async () => {
    const data = await bytes(path);
    if (!data || data.length > MAX_UPLOAD_BYTES || data.subarray(0, 5).toString() !== '%PDF-') return '';
    const { PDFParse } = await loadPdfParse();
    if (Date.now() >= deadline) return '';
    parser = new PDFParse({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false });
    const { pages } = await parser.getText({ first: MAX_PAGES });
    const candidates = pages.map(page => {
      const text = excerpt(page.text.slice(0, 20_000)).replace(/\s+/g, ' ');
      const match = text.search(technical);
      const named = models.some(model => text.toLowerCase().includes(model.toLowerCase()));
      const start = Math.max(0, match - 140);
      return { score: (match < 0 ? 0 : 2) + Number(named),
        passage: 'Page ' + page.num + ' · ' + text.slice(start, start + 480) };
    });
    return candidates.filter(page => page.score > 0).sort((a, b) => b.score - a.score)
      .slice(0, 3).map(p => p.passage).join('\n');
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<string>(resolve => {
      timer = setTimeout(() => resolve(''), Math.max(0, deadline - Date.now()));
    })]);
  } finally {
    clearTimeout(timer);
    void parser?.destroy().catch(() => undefined);
  }
}

export async function enrichManuals(db: Db, context: EngineeringContext): Promise<EngineeringContext> {
  const lines = context.lines.filter(l => l.selected && l.productId && l.manualIds.length);
  const ids = [...new Set(lines.flatMap(l => l.manualIds))];
  if (!ids.length) return context;
  const guides = await db.select({
    id: productManuals.id, name: productManuals.name, fileName: productManuals.fileName,
    matchName: productManuals.matchName, fileUrl: productManuals.fileUrl,
  }).from(productManuals).where(and(inArray(productManuals.id, ids),
    sql`not exists (select 1 from projects.feature_settings where id in ('manuals', 'manual_matching') and not enabled)`
  )).orderBy(asc(productManuals.id));
  let read = 0;
  const deadline = Date.now() + MAX_MS;
  for (const guide of guides) {
    const source = context.sources.find(s => s.kind === 'manual' && s.id === 'manual:' + guide.id);
    if (!source || source.url !== '/api/projects/manuals/' + encodeURIComponent(guide.id) + '/file' ||
        !/^\/(?:os-manuals|uploads)\/manuals\//.test(guide.fileUrl)) continue;
    const products = lines.filter(l => l.manualIds.includes(guide.id) && matchesManual(l, guide));
    if (!products.length) continue;
    if (Date.now() >= deadline || read >= MAX_GUIDES) {
      context.warnings.push('The manual review reached its limit. Check remaining guides directly.');
      break;
    }
    read++;
    const text = await sections(guide.fileUrl, products.map(l => l.model || l.sku).filter(Boolean), deadline).catch(() => '');
    if (!text) {
      context.warnings.push(`No usable excerpt from “${source.title}”. Check the manual directly.`);
      continue;
    }
    source.text = products.map(l => l.manufacturer + ' ' + (l.model || l.sku)).join(', ').slice(0, 140) + '\n' + text;
    source.leadOnly = false;
  }
  return context;
}
