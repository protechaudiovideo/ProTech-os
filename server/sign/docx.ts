// Word (.docx) → PDF for Sign, free and inside ProTech OS (Ben, Dec 9; replaces A-SGN-09's LibreOffice).
//
// 1. The Replit app's safety checks run first (SGN-007): a real Word file, not too big, no macros, no embedded
//    objects, no links to outside content.
// 2. A headless Chromium draws the document with docx-preview and prints it to a PDF with real, selectable text.
//    On Vercel the browser comes from @sparticuz/chromium (built for serverless); elsewhere (tests, local) from
//    CHROMIUM_PATH or Playwright's Chromium. The page can't load anything from the network.
// 3. Common Word fonts are swapped for free look-alikes with the same letter widths, so line and page breaks
//    stay close to Word: Calibri → Carlito, Cambria → Caladea, Arial → Arimo, Times New Roman → Tinos,
//    Courier New → Cousine (all SIL Open Font License).
// The result then goes through the same PDF checks and flattening as any uploaded PDF (files.ts).
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import JSZip from 'jszip';
import { HttpError } from '../lib/http';

const require = createRequire(import.meta.url);

const FAILED = 'Word conversion failed. Export this document as a PDF and upload it instead.';
const EXTERNAL = 'This DOCX links to external content. Export it as PDF before uploading.';

/** SGN-007: the Replit app's checks, before anything renders the file. */
export async function checkDocx(bytes: Buffer): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new HttpError(422, FAILED);
  }
  const entries = Object.values(zip.files);
  if (!zip.file('word/document.xml')) throw new HttpError(422, FAILED);
  if (entries.length > 5000) throw new HttpError(422, FAILED);
  let total = 0;
  for (const e of entries) {
    // JSZip keeps the declared sizes from the central directory.
    total += (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    const name = e.name.toLowerCase();
    if (/vbaproject/.test(name) || name.includes('/embeddings/') || name.includes('externallink')) {
      throw new HttpError(422, name.includes('externallink') ? EXTERNAL : FAILED);
    }
  }
  if (total > 100 * 1024 * 1024) throw new HttpError(422, FAILED);
  for (const e of entries) {
    if (!e.name.endsWith('.rels')) continue;
    const size = (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (size > 1024 * 1024) throw new HttpError(422, FAILED);
    const xml = await e.async('string');
    if (/TargetMode\s*=\s*["']External["']/i.test(xml)) throw new HttpError(422, EXTERNAL);
  }
}

const FONTS: Array<[family: string, pkg: string]> = [
  ['Calibri', 'carlito'], ['Carlito', 'carlito'], ['Cambria', 'caladea'], ['Caladea', 'caladea'],
  ['Arial', 'arimo'], ['Helvetica', 'arimo'], ['Times New Roman', 'tinos'], ['Times', 'tinos'],
  ['Courier New', 'cousine'], ['Courier', 'cousine'],
];

/** A package's folder in node_modules (some packages don't export their browser builds or package.json). */
function packageDir(pkg: string): string {
  let dir = path.dirname(require.resolve(pkg));
  while (path.basename(dir) !== pkg.split('/').pop() || !path.basename(path.dirname(dir)).match(/^(node_modules|@[^/]+)$/)) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`cannot find ${pkg}`);
    dir = up;
  }
  return dir;
}

let pageAssets: Promise<string> | undefined;
/** The scripts and @font-face rules the rendering page needs, read once from node_modules. */
function assets(): Promise<string> {
  pageAssets ??= (async () => {
    // On Vercel the build copies these into server/assets/vendor (scripts/build-server.mjs); elsewhere they're
    // read from node_modules.
    const vendor = path.join(process.cwd(), 'server/assets/vendor');
    const fromVendor = (name: string) => readFile(path.join(vendor, name));
    const js = async (pkg: string, file: string) =>
      (await fromVendor(path.basename(file)).catch(() => readFile(path.join(packageDir(pkg), file)))).toString('utf8');
    const [jszip, docxPreview] = await Promise.all([js('jszip', 'dist/jszip.min.js'), js('docx-preview', 'dist/docx-preview.min.js')]);
    const faces: string[] = [];
    for (const [family, pkg] of FONTS) {
      for (const [weight, style] of [['400', 'normal'], ['700', 'normal'], ['400', 'italic'], ['700', 'italic']] as const) {
        const name = `${pkg}-latin-${weight}-${style}.woff2`;
        const data = await fromVendor(name).catch(() => readFile(path.join(packageDir(`@fontsource/${pkg}`), 'files', name)).catch(() => null));
        if (data) faces.push(`@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url(data:font/woff2;base64,${data.toString('base64')}) format("woff2");}`);
      }
    }
    return `<style>${faces.join('')}</style><script>${jszip}</script><script>${docxPreview}</script>`;
  })().catch((e) => {
    pageAssets = undefined;
    throw e;
  });
  return pageAssets;
}

async function browserPath(): Promise<{ executablePath: string; args: string[] }> {
  const local = process.env.CHROMIUM_PATH ?? process.env.PW_CHROMIUM_PATH;
  if (local) return { executablePath: local, args: ['--no-sandbox'] };
  if (process.env.VERCEL) {
    const chromium = (await import('@sparticuz/chromium')).default;
    return { executablePath: await chromium.executablePath(), args: chromium.args };
  }
  // Tests and local runs: Playwright's Chromium (a dev dependency; never loaded on Vercel).
  const devOnly = 'playwright'; // a variable, so Vercel's bundler doesn't pack this test-only package
  const { chromium } = (await import(devOnly)) as typeof import('playwright');
  return { executablePath: chromium.executablePath(), args: ['--no-sandbox'] };
}

/** Converts a checked .docx to PDF bytes. Throws a 422 with the app's message when it can't. */
export async function convertDocx(bytes: Buffer, timeoutMs = 45_000): Promise<Buffer> {
  await checkDocx(bytes);
  let browser: import('puppeteer-core').Browser;
  try {
    const puppeteer = (await import('puppeteer-core')).default;
    const { executablePath, args } = await browserPath();
    browser = await puppeteer.launch({ executablePath, args, headless: true });
  } catch (e) {
    console.error('[sign] Word converter could not start:', e instanceof Error ? e.message : 'unknown error');
    throw new HttpError(422, FAILED);
  }
  const timer = setTimeout(() => void browser.close().catch(() => undefined), timeoutMs);
  try {
    const page = await browser.newPage();
    // Nothing leaves the server: every request other than the page's own data is refused.
    await page.setRequestInterception(true);
    page.on('request', (r) => (/^(data|blob|about):/.test(r.url()) ? r.continue() : r.abort()));
    await page.setJavaScriptEnabled(true);
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8">${await assets()}
      <style>html,body{margin:0;padding:0;background:#fff}.docx-wrapper{background:#fff!important;padding:0!important}
      section.docx{box-shadow:none!important;margin:0!important;break-after:page}</style></head><body><div id="out"></div></body></html>`, { waitUntil: 'load' });
    const size = await page.evaluate(async (b64: string) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const w = window as unknown as { docx: { renderAsync: (d: Uint8Array, el: HTMLElement, s: HTMLElement | null, o: object) => Promise<void> } };
      const out = document.getElementById('out')!;
      await w.docx.renderAsync(bin, out, null, {
        inWrapper: false, breakPages: true, ignoreLastRenderedPageBreak: false, renderHeaders: true, renderFooters: true,
        renderFootnotes: true, renderEndnotes: true, useBase64URL: true, experimental: false,
      });
      await document.fonts.ready;
      const first = out.querySelector('section.docx') as HTMLElement | null;
      if (!first) return null;
      const cs = getComputedStyle(first);
      // Word's page size and margins (on the section) become the PDF page and its margins, so long sections
      // flow onto further pages with the same margins.
      const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => parseFloat(v) || 0);
      const width = first.getBoundingClientRect().width; // border box: Word's page width, margins included
      const height = parseFloat(cs.minHeight || cs.height) || width * 1.294;
      for (const s of out.querySelectorAll('section.docx')) {
        const el = s as HTMLElement;
        el.style.padding = '0'; el.style.width = 'auto'; el.style.minHeight = '0'; el.style.height = 'auto';
      }
      const style = document.createElement('style');
      style.textContent = `@page{size:${width}px ${height}px;margin:${pad[0]}px ${pad[1]}px ${pad[2]}px ${pad[3]}px}`;
      document.head.appendChild(style);
      return { width, height, sections: out.querySelectorAll('section.docx').length };
    }, bytes.toString('base64'));
    if (!size || !size.sections) throw new Error('nothing rendered');
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    return Buffer.from(pdf);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error('[sign] Word conversion failed:', e instanceof Error ? e.message : 'unknown error');
    throw new HttpError(422, FAILED);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => undefined);
  }
}
