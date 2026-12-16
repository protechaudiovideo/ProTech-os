// pdf-parse, loaded only when a PDF is read (Projects and Rack Builder).
//
// pdf.js (inside pdf-parse) needs the @napi-rs/canvas package for DOMMatrix and friends as soon as it loads, and a
// worker file to parse with. It finds both indirectly, so Vercel's bundler can't see them and left them out: the
// whole server then failed to start on Vercel (Rack Builder imported pdf-parse at the top). Naming them here makes
// them ship, and loading on first use means a PDF problem can only break the request that reads a PDF.
type PdfParseModule = typeof import('pdf-parse');

let loading: Promise<PdfParseModule> | undefined;

export function loadPdfParse(): Promise<PdfParseModule> {
  loading ??= (async () => {
    await import('@napi-rs/canvas');
    const mod = await import('pdf-parse');
    const worker = await import('pdf-parse/worker');
    mod.PDFParse.setWorker(worker.getData());
    return mod;
  })().catch((err) => {
    loading = undefined;
    throw err;
  });
  return loading;
}
