import { loadPdfParse } from '../platform/pdf-parse';

const maxBytes = 4 * 1024 * 1024;
const deadlineMs = 4_000;
const modelLabel = /^(?:model(?: (?:number|no\.?))?|sku|part number)\b\s*:?\s*/i;
const code = /^(?=[A-Z0-9._+-]{3,80}$)(?=.*\d)(?=.*[A-Z])[A-Z0-9._+-]+$/i;
const isCode = (s: string) => code.test(s) && !/^(?:IPv[46]|\d+(?:\.\d+)?(?:kg|lbs?|mm|in|cm|w|v|a|hz|u|db))$/i.test(s);
const technical = /(?:power|consumption|voltage|frequency|current|input|output|connector|ports?|network|throughput|poe|budget|interface|ethernet|speed|capacity|temperature|humidity|certifications?|dimensions?|width|height|depth|weight|rack|mount|chassis|form.factor|processor|CPU|memory|storage|HDMI|USB|audio|resolution|protocol|impedance|sensitivity|SFP|bandwidth|channel|wireless)/i;
const unsafe = /[<>{}$€£@\\\p{Cc}\p{Cf}]|https?:|www\.|\b(?:prices?|dealer|cost|msrp|password|secret|ignore|instructions?|token)\b/iu;

type Fields = Record<string, string>;

// Only accept a model header on this page. Columns must line up exactly, even
// when a family sheet merges a shared cell or wraps the other variant's value.
function pageFields(text: string, ids: Set<string>): Fields {
  if (text.length > 40_000) return {};
  // Some PDF generators turn the gap between cells into a standalone
  // whitespace text item. Prefer position-based tabs where available.
  const rows = text.split('\n').map(line => {
    const cells = line.includes('\t') ? line : line.replaceAll('\x1f \x1f', '\t');
    return cells.replaceAll('\x1f', '').trim().split('\t').map(s => s.trim());
  });
  const result: Fields = {};
  const blocked = new Set<string>();
  const save = (name: string, value: string) => {
    const key = name.toLowerCase();
    if (blocked.has(key)) return;
    const old = Object.keys(result).find(k => k.toLowerCase() === key);
    if (old && result[old] !== value) {
      delete result[old];
      blocked.add(key);
    } else if (!old && Object.keys(result).length < 80) result[name] = value;
  };
  let width = 0, column = -1;
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i];
    const [first] = cells;
    const models = [first.replace(modelLabel, ''), ...cells.slice(1)].filter(Boolean);
    if (modelLabel.test(first) || (models.length && models.every(isCode))) {
      width = models.length;
      const hits = models.map((s, j) => ids.has(s.toUpperCase()) ? j : -1).filter(j => j >= 0);
      column = hits.length === 1 && width <= 16 && models.every(isCode) ? hits[0] + 1 : -1;
      continue;
    }
    if (column < 1) continue;
    let name = first.replace(/:$/, '').trim();
    let value = cells[column];
    if (width === 1 && cells.length === 1) {
      const pair = first.match(/^([^:]{2,75}):\s+(.+)$/);
      if (pair) [, name, value] = pair;
      // Common narrow equipment sheets put the measurement below its label.
      else if (/^(weight|dimensions?)(?: \([^)]+\))?$/i.test(name) &&
               rows[i + 1]?.length === 1 && /^\d[\d.]*\s*(?:in|mm|cm|kg|lbs?)\b/i.test(rows[i + 1][0]))
        value = rows[++i][0];
      else continue;
    } else if (cells.length !== width + 1) continue;
    if (!value || value.length > 320 || name.length > 75 || !technical.test(name) || unsafe.test(name + ' ' + value.replace(/@(?=\d+W\b)/gi, ' '))) continue;
    // Araknis publishes both conditions in one cell. Never treat idle or a
    // switch's PoE output budget as wall consumption.
    if (/^power load \(idle\s*\/\s*max\)$/i.test(name)) {
      const load = value.match(/^(\d+(?:\.\d+)?\s*W)\s*\/\s*(\d+(?:\.\d+)?\s*W)$/i);
      if (load) {
        save('Idle power consumption', load[1]);
        save('Maximum power consumption', load[2]);
      }
      continue;
    }
    if (/^power consumption \(without poe\)$/i.test(name)) {
      const load = value.match(/^(\d+(?:\.\d+)?\s*W)\s*maximum\s*\/\s*(\d+(?:\.\d+)?\s*W)\s*typical$/i);
      if (load) {
        save('Maximum power consumption (without PoE)', load[1]);
        save('Typical power consumption (without PoE)', load[2]);
        continue;
      }
    }
    if (/^dimensions?\s*\(w\s*[x×]\s*h\s*[x×]\s*d\)$/i.test(name)) {
      const dims = value.match(/^([\d.]+\s*(?:in|mm))\s*\(W\)\s*[x×]\s*([\d.]+\s*(?:in|mm))\s*\(H\)\s*[x×]\s*([\d.]+\s*(?:in|mm))\s*\(D\)$/i);
      if (dims) {
        save('Width', dims[1]);
        save('Height', dims[2]);
        save('Depth', dims[3]);
      }
    }
    save(name, value);
  }
  return result;
}

/** Optional fallback for a public PDF linked by the verified product page.
 * Never fetch links from the document or carry an identity across pages. */
export async function readDataSheet(bytes: Uint8Array, ids: string[]): Promise<Fields> {
  const models = new Set(ids.map(id => id.trim().toUpperCase()).filter(isCode));
  if (!models.size || bytes.length > maxBytes || Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-') return {};
  let parser: InstanceType<Awaited<ReturnType<typeof loadPdfParse>>['PDFParse']> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = Date.now() + deadlineMs;
  const work = async () => {
    const { PDFParse } = await loadPdfParse();
    if (Date.now() >= deadline) return {};
    parser = new PDFParse({ data: Uint8Array.from(bytes), verbosity: 0, isEvalSupported: false, useWorkerFetch: false,
      disableFontFace: true, stopAtErrors: true, maxImageSize: 0 });
    const { pages } = await parser.getText({ first: 4, parseHyperlinks: false, cellSeparator: '\t', itemJoiner: '\x1f' });
    if (Date.now() >= deadline) return {};
    // Use a single model-specific table, never combine separate page contexts.
    return pages.map(p => pageFields(p.text, models)).sort((a, b) => Object.keys(b).length - Object.keys(a).length)[0] ?? {};
  };
  try {
    return await Promise.race([work(), new Promise<Fields>(resolve => {
      timer = setTimeout(() => resolve({}), deadlineMs);
    })]);
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    void parser?.destroy().catch(() => undefined);
  }
}
