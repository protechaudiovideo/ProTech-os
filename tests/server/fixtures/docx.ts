// Builds small Word (.docx) files for the Sign tests, with the parts Word itself writes.
import JSZip from 'jszip';

const CT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const para = (text: string, opts: { bold?: boolean; pageBreakBefore?: boolean } = {}) =>
  `<w:p>${opts.pageBreakBefore ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${opts.bold ? '<w:b/>' : ''}<w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** A one- or two-page agreement: heading, paragraphs, a small table, and (optionally) a second page. */
export async function makeDocx(opts: { pages?: 1 | 2; extra?: Record<string, string>; documentRels?: string } = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CT);
  zip.file('_rels/.rels', RELS);
  const table = `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>
    <w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p><w:r><w:t>Sonos Amp</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$699</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const body = [
    para('Installation Agreement', { bold: true }),
    para('This agreement is between ProTech Audio &amp; Video and the Client named below.'),
    table,
    para('Client signature: ____________________'),
    ...(opts.pages === 2 ? [para('Page two: terms and conditions.', { pageBreakBefore: true })] : []),
  ].join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}
<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  if (opts.documentRels) zip.file('word/_rels/document.xml.rels', opts.documentRels);
  for (const [name, content] of Object.entries(opts.extra ?? {})) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}
