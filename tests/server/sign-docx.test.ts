// Sign: Word files are checked and converted to PDF inside ProTech OS (SGN-007; Ben, Dec 9: a free option
// instead of the Replit app's LibreOffice). Conversion uses a real headless Chromium (Playwright's in tests).
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createUser, loggedIn } from './helpers';
import { makeDocx } from './fixtures/docx';
import { upload, useSignTestEnv } from './sign-fixtures';
import { checkDocx, convertDocx } from '../../server/sign/docx';

useSignTestEnv();

const RELS_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
const refusal = async (bytes: Buffer) => checkDocx(bytes).then(() => null, (e: { status: number; message: string }) => ({ status: e.status, message: e.message }));
const FAILED = 'Word conversion failed. Export this document as a PDF and upload it instead.';
const EXTERNAL = 'This DOCX links to external content. Export it as PDF before uploading.';

describe('Word files (SGN-007)', () => {
  it('turns a two-page Word agreement into a Letter-size PDF with real text, keeping the Word original', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const docx = await makeDocx({ pages: 2 });
    const res = await upload(a, docx, 'Lee install.docx', 'Lee install');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.pageCount).toBe(2);

    const prepared = await a.get(`/api/sign/documents/${res.body.id}/pdf`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(prepared.headers['content-type']).toMatch(/application\/pdf/);
    const pdf = await PDFDocument.load(prepared.body as Buffer);
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 612, height: 792 }); // Word's 8.5 × 11 in page

    const original = await a.get(`/api/sign/documents/${res.body.id}/pdf?version=original`);
    expect(original.headers['content-type']).toMatch(/wordprocessingml/);
  });

  it('keeps the text selectable (not a picture of the page)', async () => {
    const pdf = await convertDocx(await makeDocx());
    // Chromium writes text as font glyphs: the page content uses text operators and embeds fonts.
    const raw = pdf.toString('latin1');
    expect(raw).toMatch(/\/FontFile2|\/FontFile3|\/Type\s*\/Font/);
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });

  it('refuses unsafe or broken Word files with the Replit app’s messages', async () => {
    expect(await refusal(await makeDocx())).toBeNull();
    expect(await refusal(Buffer.from('PK\u0003\u0004 not really a docx'))).toEqual({ status: 422, message: FAILED });
    expect(await refusal(await makeDocx({ extra: { 'word/vbaProject.bin': 'macro' } }))).toEqual({ status: 422, message: FAILED });
    expect(await refusal(await makeDocx({ extra: { 'word/embeddings/oleObject1.bin': 'object' } }))).toEqual({ status: 422, message: FAILED });
    expect(await refusal(await makeDocx({ extra: { 'xl/externalLinks/externalLink1.xml': '<x/>' } }))).toEqual({ status: 422, message: EXTERNAL });
    const external = `${RELS_HEAD}<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.com/x.png" TargetMode="External"/></Relationships>`;
    expect(await refusal(await makeDocx({ documentRels: external }))).toEqual({ status: 422, message: EXTERNAL });
    expect(await refusal(await makeDocx({ documentRels: RELS_HEAD + ' '.repeat(1024 * 1024 + 10) + '</Relationships>' }))).toEqual({ status: 422, message: FAILED });
    const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`word/media/n${i}.txt`, 'x']));
    expect(await refusal(await makeDocx({ extra: many }))).toEqual({ status: 422, message: FAILED });
    const JSZip = (await import('jszip')).default;
    const noBody = new JSZip(); noBody.file('[Content_Types].xml', '<Types/>');
    expect(await refusal(await noBody.generateAsync({ type: 'nodebuffer' }))).toEqual({ status: 422, message: FAILED });
  });

  it('says plainly when the converter can’t run, instead of a server error', async () => {
    const saved = process.env.CHROMIUM_PATH;
    process.env.CHROMIUM_PATH = '/nonexistent/chrome';
    try {
      await expect(convertDocx(await makeDocx())).rejects.toMatchObject({ status: 422, message: FAILED });
    } finally {
      if (saved === undefined) delete process.env.CHROMIUM_PATH; else process.env.CHROMIUM_PATH = saved;
    }
  });
});
