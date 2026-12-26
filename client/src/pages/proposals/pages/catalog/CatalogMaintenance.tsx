import { DisclosureSummary } from '@/components/ui/disclosure';
import { Input } from '@/components/ui/input';
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Product } from '@shared/proposals/schemas';
import { apiFetch, errorMessage } from '../../lib/api';
import { Button } from '../../components/ui';

type Change = Pick<Product, 'id' | 'updatedAt'> & Partial<Pick<Product, 'name' | 'description'>>;
interface Plan { action: 'copy' | 'photos'; rows: Change[]; byId: Map<string, Product> }
type Result = { id: string; status: 'saved' | 'unchanged' | 'failed' | 'conflict' };

async function readCatalog() {
  const result = new Map<string, Product>();
  let offset = 0;
  for (;;) {
    const { products, total } = await apiFetch<{ products: Product[]; total: number }>(`/api/catalog?limit=200&offset=${offset}`);
    products.forEach(p => result.set(p.id, p));
    offset += products.length;
    if (offset >= total || !products.length) {
      if (result.size !== total) throw Error('The catalog changed. Refresh and try again.');
      return result;
    }
  }
}

export function CatalogMaintenance() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Plan>();
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const stop = useRef(false);
  const preview = async (changes?: File) => {
    setError('');
    setBusy(true);
    setPlan(undefined);
    setResults([]);
    try {
      const byId = await readCatalog();
      if (!changes) {
        const rows = Array.from(byId.values()).filter(p => p.imageUrl.startsWith('https://')).map(({id, updatedAt}) => ({id, updatedAt}));
        setPlan({ action: 'photos', byId, rows });
      } else {
        if (changes.size > 5_000_000) throw Error('Use a file under 5 MB.');
        const rows: Change[] = JSON.parse(await changes.text());
        if (!Array.isArray(rows) || new Set(rows.map(r => r.id)).size !== rows.length ||
          rows.some(r => !byId.has(r.id) || typeof r.updatedAt !== 'string' || !r.name?.trim() || !r.description?.trim() ||
            r.name.length > 180 || r.description.length > 3000 || Object.keys(r).some(k => !['id','updatedAt','name','description'].includes(k)))) {
          throw Error('Supply unique product IDs, versions, names and descriptions from this catalog.');
        }
        setPlan({ action: 'copy', byId, rows });
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const run = async (pilot = false) => {
    if (!plan || busy) return;
    setBusy(true);
    setError('');
    stop.current = false;
    const size = plan.action === 'photos' ? 12 : 50;
    try {
      for (let i = results.length; i < plan.rows.length && !stop.current; i += size) {
        const { results: batch } = await apiFetch<{ results: Result[] }>('/api/catalog/maintenance', {
          body: { action: plan.action, rows: plan.rows.slice(i, i + size) },
        });
        setResults(prev => [...prev, ...batch]);
        if (pilot) break;
        if (batch.every(r => r.status === 'failed')) throw Error('Batch failed. Check the source files before continuing.');
      }
    } catch (e) { setError(errorMessage(e)); }
    finally {
      setBusy(false);
      for (const key of ['catalog', 'catalog-picker', 'co-catalog']) void qc.invalidateQueries({ queryKey: [key] });
    }
  };
  const issues = results.filter(r => r.status === 'failed' || r.status === 'conflict');
  return <details className="card cat-maintenance">
    <DisclosureSummary density="row">Catalog maintenance</DisclosureSummary>
    <p className="small muted">Save D-Tools photos in private storage or review a file of product names and descriptions. Prices and saved proposals stay unchanged.</p>
    <div className="row wrap">
      <Button size="s" disabled={busy} onClick={() => preview()}>Review external photos</Button>
      <Button size="s" disabled={busy} onClick={() => file.current?.click()}>Review product copy</Button>
      <Input type="file" hidden ref={file} accept=".json" onChange={e => {
        const selected = e.target.files?.[0];
        if (selected) void preview(selected);
        e.target.value = '';
      }} />
    </div>
    {error && <p role="alert">{error}</p>}
    {busy && !plan && <p role="status">Checking products…</p>}
    {plan && <>
      <p role="status">{results.length} of {plan.rows.length} checked · {results.filter(r => r.status === 'saved').length} saved · {issues.length} need review</p>
      {issues.length > 0 && <ul className="cat-review">{issues.map(r => <li key={r.id}>{plan.byId.get(r.id)?.sku} · {r.status === 'conflict' ? 'Edited since review' : 'Could not save'}</li>)}</ul>}
      {!busy && results.length < plan.rows.length && <>
        <ul className="cat-review">{plan.rows.slice(results.length).map(r => {
          const old = plan.byId.get(r.id)!;
          return <li key={r.id}><strong>{old.manufacturer} · {old.sku}</strong>
            {old.updatedAt !== r.updatedAt ? <p>Changed since export. Will skip.</p> :
              plan.action === 'photos' ? <p>{old.name} · {new URL(old.imageUrl).hostname}</p> :
              <><p>{old.name} → {r.name}</p><p className="muted">{old.description || 'No description'} → {r.description}</p></>}
          </li>;
        })}</ul>
        {results.length === 0 && plan.action === 'photos' && plan.rows.length > 12 &&
          <Button size="s" onClick={() => run(true)}>Test first 12 photos</Button>}
        <Button size="s" variant="primary" onClick={() => run()}>{results.length ? 'Continue batch' : plan.action === 'photos' ? 'Save private copies' : 'Apply reviewed copy'}</Button>
      </>}
      {busy && <Button size="s" onClick={() => {stop.current = true;}}>Pause after batch</Button>}
    </>}
  </details>;
}
