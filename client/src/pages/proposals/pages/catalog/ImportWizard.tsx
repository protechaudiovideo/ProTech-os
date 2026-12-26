import { DisclosureSummary } from '@/components/ui/disclosure';
import { Table } from '@/components/ui/table';
import { Input as KitInput } from '@/components/ui/input';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { LIMITS } from '@shared/proposals/constants';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { isUnifiLine, unifiPrice } from '@shared/proposals/pricing-rules';
import { formatCents } from '@shared/proposals/money';
import {
  chunk,
  guessMapping,
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  prepareSheet,
  REQUIRED_FIELDS,
  type ColumnMapping,
  type ImportField,
  type ImportPreview,
  type ImportRow,
} from '@shared/proposals/priceSheet';
import { apiFetch, errorMessage } from '../../lib/api';
import { Badge, Banner, Button, Checkbox, Dialog, Field, Input, Select, useToast } from '../../components/ui';

function previewPrice({ fields }: ImportRow) {
  const { manufacturer = '', name = '', sku = '', model = '' } = fields;
  const rules = DEFAULT_BUSINESS_RULES.proposalPricing;
  if (isUnifiLine({ manufacturer, name, sku, model, kind: 'equipment' }, rules.unifiBrands)) {
    const price = unifiPrice(fields.costCents, rules.unifiMarkupPercent);
    return price === null ? <Badge tone="signal">check cost</Badge> : formatCents(price);
  }
  return fields.priceCents !== undefined ? formatCents(fields.priceCents) : <Badge tone="signal">keep / needs price</Badge>;
}

interface ParsedSheet {
  format: 'csv' | 'tsv' | 'xlsx';
  sheetName?: string;
  headers: string[];
  rows: string[][];
  rowNumbers: number[];
  rowCount: number;
}

interface BatchResponse {
  added: number;
  updated: number;
  importId: string | null;
}

type Step = 'upload' | 'map' | 'preview' | 'import' | 'done';

interface ImportProgress {
  batches: ImportRow[][];
  next: number;
  added: number;
  updated: number;
  importId: string | null;
  error: string | null;
}

const MAPPING_ORDER: ImportField[] = ['name', 'sku', 'manufacturer', 'model', 'category', 'priceCents', 'costCents', 'laborHours', 'taxable', 'description', 'imageUrl', 'sourceUrl', 'supplier', 'supplierSku', 'unit', 'id'];

export function ImportWizard({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [importName, setImportName] = useState('');
  const [defaultCategory, setDefaultCategory] = useState('');
  const [defaultSupplier, setDefaultSupplier] = useState('');
  const [pricesReviewed, setPricesReviewed] = useState(true);
  const [updatePrices, setUpdatePrices] = useState(false);
  const [review, setReview] = useState<ImportPreview[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [parsePending, setParsePending] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [running, setRunning] = useState(false);

  const reset = () => {
    setStep('upload');
    setFileName('');
    setSheet(null);
    setMapping({});
    setImportName('');
    setDefaultCategory('');
    setDefaultSupplier('');
    setPricesReviewed(true);
    setUpdatePrices(false);
    setReview([]);
    setConfirmed(false);
    setParseError(null);
    setProgress(null);
  };

  const parsedRows = useMemo(
    () => (sheet ? prepareSheet(sheet.rows, sheet.rowNumbers, mapping, { defaultCategory, defaultSupplier }) : null),
    [sheet, mapping, defaultCategory, defaultSupplier],
  );

  const prepared = useMemo(() => {
    if (!parsedRows || step === 'map' || !review.length) return parsedRows;
    const rows = parsedRows.rows.map((r, i) => ({ ...r, preview: review[i] })).filter(r => !r.preview.skip);
    return { ...parsedRows, rows, stats: { ...parsedRows.stats, validRows: rows.length,
      missingPrice: rows.filter(r => !r.preview.match && r.fields.priceCents === undefined).length } };
  }, [parsedRows, review, step]);

  const previewImport = async () => {
    if (!parsedRows) return;
    setParsePending(true);
    setParseError(null);
    setConfirmed(false);
    try {
      const all: ImportPreview[] = [];
      for (const batch of chunk(parsedRows.rows)) {
        const res = await apiFetch<{ preview: ImportPreview[] }>('/api/catalog', {
          method: 'POST', body: { preview: true, updatePrices, pricesReviewed,
            products: batch.map(r => ({ ...r.fields, rowNumber: r.rowNumber })) },
        });
        if (res.preview.length !== batch.length || res.preview.some((r, i) => r.rowNumber !== batch[i].rowNumber))
          throw new Error('The preview is incomplete. Please review the sheet again.');
        all.push(...res.preview);
      }
      setReview(all);
      setStep('preview');
    } catch (e) {
      setParseError(errorMessage(e));
    } finally {
      setParsePending(false);
    }
  };

  const onFile = async (file: File) => {
    setParseError(null);
    if (file.size > LIMITS.priceSheetBytes) {
      setParseError('Price sheets must be 10 MB or smaller.');
      return;
    }
    setParsePending(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const parsed = await apiFetch<ParsedSheet>('/api/catalog/parse', { method: 'POST', body: fd });
      setSheet(parsed);
      setFileName(file.name);
      setImportName(file.name.replace(/\.[^.]+$/, '').slice(0, 180));
      setMapping(guessMapping(parsed.headers));
      setStep('map');
    } catch (e) {
      setParseError(errorMessage(e));
    } finally {
      setParsePending(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const startImport = () => {
    if (!prepared) return;
    setProgress({ batches: chunk(prepared.rows, LIMITS.catalogBatch), next: 0, added: 0, updated: 0, importId: null, error: null });
    setStep('import');
    void runBatches({ batches: chunk(prepared.rows, LIMITS.catalogBatch), next: 0, added: 0, updated: 0, importId: null, error: null });
  };

  const runBatches = async (state: ImportProgress) => {
    setRunning(true);
    let s = { ...state, error: null as string | null };
    setProgress(s);
    while (s.next < s.batches.length) {
      const batch = s.batches[s.next];
      const isLast = s.next === s.batches.length - 1;
      try {
        const res = await apiFetch<BatchResponse>('/api/catalog', {
          method: 'POST',
          body: {
            updatePrices,
            products: batch.map((r) => ({ ...r.fields, defaults: r.defaults, rowNumber: r.rowNumber,
              ...(r.preview?.match ? { id: r.preview.match.id, expectedUpdatedAt: r.preview.match.updatedAt } : {}) })),
            ...(s.importId ? { importId: s.importId } : { importName: importName.trim() || fileName || 'Price sheet' }),
            pricesReviewed,
            final: isLast,
            totalRows: prepared?.stats.validRows,
          },
        });
        s = { ...s, next: s.next + 1, added: s.added + res.added, updated: s.updated + res.updated, importId: res.importId ?? s.importId };
        setProgress(s);
      } catch (e) {
        s = { ...s, error: errorMessage(e) };
        setProgress(s);
        setRunning(false);
        await qc.invalidateQueries({ queryKey: ['catalog'] });
        return;
      }
    }
    setRunning(false);
    await qc.invalidateQueries({ queryKey: ['catalog'] });
    await qc.invalidateQueries({ queryKey: ['catalog-picker'] });
    await qc.invalidateQueries({ queryKey: ['co-catalog'] });
    await qc.invalidateQueries({ queryKey: ['workspace'] });
    setStep('done');
    toast.show({ kind: 'success', message: `Import finished: ${s.added} added, ${s.updated} updated.` });
  };

  const committedRows = progress ? progress.batches.slice(0, progress.next).reduce((n, b) => n + b.length, 0) : 0;
  const failedBatch = progress && progress.error ? progress.batches[progress.next] : null;

  const footer = (() => {
    switch (step) {
      case 'upload':
        return <Button onClick={() => onOpenChange(false)}>Cancel</Button>;
      case 'map':
        return (
          <>
            <Button disabled={parsePending} onClick={() => setStep('upload')}>Back</Button>
            <Button variant="primary" disabled={!prepared || prepared.missingRequiredMappings.length > 0} pending={parsePending} onClick={previewImport}>
              Preview import
            </Button>
          </>
        );
      case 'preview':
        return (
          <>
            <Button onClick={() => setStep('map')}>Back to mapping</Button>
            <Button variant="primary" disabled={!prepared || prepared.stats.validRows === 0 || !confirmed} onClick={startImport}>
              Import {prepared?.stats.validRows.toLocaleString()} products
            </Button>
          </>
        );
      case 'import':
        return progress?.error ? (
          <>
            <Button onClick={() => onOpenChange(false)}>Close</Button>
            <Button variant="primary" onClick={() => progress && runBatches(progress)}>
              Retry from batch {progress.next + 1}
            </Button>
          </>
        ) : (
          <Button disabled>Importing…</Button>
        );
      case 'done':
        return (
          <>
            <Button onClick={reset}>Import another sheet</Button>
            <Button variant="primary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </>
        );
    }
  })();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (running || parsePending) return;
        if (!o) reset();
        onOpenChange(o);
      }}
      wide
      title="Import a price sheet"
      description={sheet ? `${fileName}${sheet.sheetName ? ` · worksheet “${sheet.sheetName}”` : ''} · ${sheet.rowCount.toLocaleString()} rows` : 'CSV, TSV or XLSX up to 10 MB and 10,000 product rows.'}
      footer={footer}
    >
      <ol className="wizard-steps" aria-label="Import steps">
        {(['upload', 'map', 'preview', 'import'] as const).map((s, i) => {
          const order = ['upload', 'map', 'preview', 'import', 'done'];
          const state = order.indexOf(step) > i ? 'done' : step === s ? 'current' : 'todo';
          return (
            <li key={s} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
              {['Upload', 'Map columns', 'Review', 'Import'][i]}
            </li>
          );
        })}
      </ol>

      {step === 'upload' && (
        <div className="stack-l">
          <div className="dropzone">
            <FileSpreadsheet size={28} aria-hidden />
            <div>
              <strong>Choose a price sheet</strong>
              <div className="small muted">.csv, .tsv or .xlsx · 10 MB maximum · First worksheet only. Review and confirm before importing.</div>
            </div>
            <KitInput ref={fileRef} type="file" variant="file-trigger" id="pricesheet-file" accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
            <Button variant="primary" icon={<Upload aria-hidden />} pending={parsePending} onClick={() => fileRef.current?.click()}>
              Select file
            </Button>
          </div>
          {parseError && <Banner kind="danger" title="The file could not be read">{parseError}</Banner>}
          <details><DisclosureSummary>Column mapping and product matching</DisclosureSummary>
          <Banner kind="info" title="How importing works">
            <ul className="wizard-notes">
              <li>Prices are US dollars. “$1,234.50” and “1234.5” both work; negative or invalid amounts are flagged.</li>
              <li>Formulas are never evaluated. XLSX formula cells are rejected — paste values only, then upload.</li>
              <li>Match by product ID, manufacturer and SKU, or a unique SKU. Existing listings are protected unless you choose to update prices.</li>
              <li>Blank cells keep the existing value; an explicit 0 is a value. New products without a selling price are marked <em>Needs price</em>.</li>
              <li>Nothing is imported until you review the preview and confirm.</li>
            </ul>
          </Banner>
          </details>
        </div>
      )}

      {step === 'map' && sheet && prepared && (
        <fieldset disabled={parsePending} className="stack-l" style={{ minWidth: 0, padding: 0, border: 0 }}>
          {prepared.missingRequiredMappings.length > 0 && (
            <Banner kind="warn">Map the required columns: {prepared.missingRequiredMappings.map((f) => IMPORT_FIELD_LABELS[f]).join(' and ')}.</Banner>
          )}
          <div className="mapping-grid">
            {MAPPING_ORDER.filter((f) => IMPORT_FIELDS.includes(f)).map((f) => (
              <Field key={f} label={<>{IMPORT_FIELD_LABELS[f]}{REQUIRED_FIELDS.includes(f) && <span className="req"> required</span>}</>}>
                {(p) => (
                  <Select
                    {...p}
                    sizeVariant="s"
                    value={mapping[f] ?? ''}
                    onChange={(e) => setMapping((m) => ({ ...m, [f]: e.target.value === '' ? null : Number(e.target.value) }))}
                  >
                    <option value="">— Not imported —</option>
                    {sheet.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ))}
          </div>
          <div className="grid-3">
            <Field label="Import name" hint="Shown in import history">
              {(p) => <Input {...p} value={importName} onChange={(e) => setImportName(e.target.value)} maxLength={180} />}
            </Field>
            <Field label="Default category" hint="New products only">
              {(p) => <Input {...p} value={defaultCategory} onChange={(e) => setDefaultCategory(e.target.value)} maxLength={100} />}
            </Field>
            <Field label="Default supplier" hint="New products only">
              {(p) => <Input {...p} value={defaultSupplier} onChange={(e) => setDefaultSupplier(e.target.value)} maxLength={180} />}
            </Field>
          </div>
          <Checkbox
            label="Selling prices in this sheet are reviewed and approved (otherwise products stay “Needs price”)"
            checked={pricesReviewed}
            onChange={(e) => { setPricesReviewed(e.target.checked); if (!e.target.checked) setUpdatePrices(false); }}
          />
          {pricesReviewed && <Checkbox
            label="Update selling prices and costs on matching products. Keep all other fields and special pricing."
            checked={updatePrices}
            onChange={e => setUpdatePrices(e.target.checked)}
          />}
          {parseError && <Banner kind="danger" title="Could not preview changes">{parseError}</Banner>}
        </fieldset>
      )}

      {step === 'preview' && prepared && (
        <div className="stack-l">
          <div className="grid-4">
            <PreviewStat label="Ready to import" value={prepared.stats.validRows} tone="ok" />
            <PreviewStat label="Rows with errors (skipped)" value={prepared.stats.errorRows} tone={prepared.stats.errorRows ? 'bad' : undefined} />
            <PreviewStat label="Missing selling price" value={prepared.stats.missingPrice} tone={prepared.stats.missingPrice ? 'warn' : undefined} />
            <PreviewStat label="Blank rows ignored" value={prepared.stats.blankRowsSkipped} />
          </div>
          <p className="small muted">UniFi and Ubiquiti prices use unit cost plus {DEFAULT_BUSINESS_RULES.proposalPricing.unifiMarkupPercent}%. New items without cost stay in Needs price.</p>
          {review.some(r => r.skip) && <details>
            <DisclosureSummary density="inline">{review.filter(r => r.skip).length} rows held back</DisclosureSummary>
            <ul className="error-list">{review.filter(r => r.skip).map(r =>
              <li key={r.rowNumber}>Row {r.rowNumber} · {r.skip}</li>)}</ul>
          </details>}
          {review.some(r => r.match && !r.skip) && <details open>
            <DisclosureSummary density="inline">Price updates · {review.filter(r => r.match && !r.skip).length}</DisclosureSummary>
            <ul className="error-list">{review.map(r => {
              const m = r.match;
              if (!m || r.skip) return null;
              return <li key={r.rowNumber}>
                <strong>Row {r.rowNumber} · {m.name}</strong>
                {r.priceCents !== m.priceCents && <div>Sell {formatCents(m.priceCents)} → {formatCents(r.priceCents!)}</div>}
                {r.costCents !== m.costCents && <div>Cost {formatCents(m.costCents)} → {formatCents(r.costCents!)}</div>}
                {r.pricingStatus !== m.pricingStatus && <div>Status {m.pricingStatus} → {r.pricingStatus}</div>}
              </li>;
            })}</ul>
          </details>}
          {prepared.stats.validRows > 0 && (
            <div className="card">
              <div className="card-head">
                <h3>Source sheet sample</h3>
                <span className="xs muted">First {Math.min(8, prepared.rows.length)} of {prepared.rows.length.toLocaleString()}</span>
              </div>
              <div className="table-wrap">
                <Table layout="directory">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Name</th>
                      <th>SKU</th>
                      <th>Manufacturer</th>
                      <th className="r">Price</th>
                      <th className="r">Cost</th>
                      <th className="r">Hours</th>
                      <th>Taxable</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prepared.rows.slice(0, 8).map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="num muted">{r.rowNumber}</td>
                        <td>{r.fields.name}</td>
                        <td className="mono">{r.fields.sku}</td>
                        <td>{r.fields.manufacturer ?? <span className="muted">—</span>}</td>
                        <td className="r num">{previewPrice(r)}</td>
                        <td className="r num">{r.fields.costCents !== undefined ? formatCents(r.fields.costCents) : <span className="muted">keep</span>}</td>
                        <td className="r num">{r.fields.laborHours ?? <span className="muted">keep</span>}</td>
                        <td>{r.fields.taxable === undefined ? <span className="muted">keep</span> : r.fields.taxable ? 'Yes' : 'Exempt'}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </div>
          )}
          {prepared.errors.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h3>Rows that will not be imported</h3>
                <span className="xs muted">{prepared.errors.length.toLocaleString()} issue{prepared.errors.length === 1 ? '' : 's'}</span>
              </div>
              <ul className="error-list">
                {prepared.errors.slice(0, 60).map((e, i) => (
                  <li key={i}>
                    <span className="mono">Row {e.rowNumber}</span> {e.message}
                  </li>
                ))}
                {prepared.errors.length > 60 && <li className="muted">…and {prepared.errors.length - 60} more. Fix the sheet and upload again to include them.</li>}
              </ul>
            </div>
          )}
          {prepared.stats.validRows > 0 && <Checkbox
            label={
              prepared.stats.errorRows
                ? `I reviewed this preview. Import ${prepared.stats.validRows.toLocaleString()} valid rows and skip ${prepared.stats.errorRows.toLocaleString()} rows with errors.`
                : `I reviewed this preview. Import ${prepared.stats.validRows.toLocaleString()} rows.`
            }
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />}
        </div>
      )}

      {step === 'import' && progress && (
        <div className="stack-l" aria-live="polite">
          <div className="stack" style={{ gap: 6 }}>
            <div className="row-between small">
              <span>
                Batch {Math.min(progress.next + (progress.error ? 1 : 1), progress.batches.length)} of {progress.batches.length}
              </span>
              <span className="num">
                {committedRows.toLocaleString()} / {progress.batches.reduce((n, b) => n + b.length, 0).toLocaleString()} rows saved
              </span>
            </div>
            <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.batches.length} aria-valuenow={progress.next}>
              <span style={{ width: `${(progress.next / progress.batches.length) * 100}%` }} />
            </div>
            <div className="small muted">
              {progress.added.toLocaleString()} added · {progress.updated.toLocaleString()} updated
            </div>
          </div>
          {progress.error && failedBatch && (
            <Banner kind="danger" title={`Batch ${progress.next + 1} was not saved`}>
              <p>{progress.error}</p>
              <p style={{ marginTop: 6 }}>
                {progress.next > 0
                  ? `Batches 1–${progress.next} (${committedRows.toLocaleString()} rows, spreadsheet rows ${progress.batches[0][0].rowNumber}–${progress.batches[progress.next - 1].at(-1)!.rowNumber}) are already saved. `
                  : 'No rows have been saved yet. '}
                Batch {progress.next + 1} (rows {failedBatch[0].rowNumber}–{failedBatch.at(-1)!.rowNumber}) and later batches were not imported. Retrying updates the same products instead of duplicating them.
              </p>
            </Banner>
          )}
        </div>
      )}

      {step === 'done' && progress && (
        <div className="empty">
          <div className="empty-icon" style={{ background: 'var(--fl-success-soft)', color: 'var(--fl-success)' }} aria-hidden>
            <CheckCircle2 size={22} />
          </div>
          <h3>Import complete</h3>
          <div className="small">
            {progress.added.toLocaleString()} products added and {progress.updated.toLocaleString()} updated from {fileName}.
            {prepared && prepared.stats.missingPrice > 0 && ` ${prepared.stats.missingPrice.toLocaleString()} rows had no selling price — filter the catalog by “Needs price” to review them.`}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function PreviewStat({ label, value, tone }: { label: string; value: number; tone?: 'ok' | 'bad' | 'warn' }) {
  return (
    <div className={`card stat preview-stat ${tone ?? ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value.toLocaleString()}</span>
    </div>
  );
}
