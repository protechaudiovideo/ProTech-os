import { LayoutStack } from '@/components/ui/layout-stack';
import { useEffect, useRef, useState } from 'react';
import { post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

type Snapshot = { salt: string; end: string; rows: {fingerprint: string; delivered: boolean}[] };
const hour = 60 * 60_000;
const hex = /^[a-f0-9]{64}$/i;
const maxLength = 3_100_000;

function snapshot(value: unknown): Snapshot {
  const data = value as Partial<Snapshot> | null;
  if (!data || typeof data.salt !== 'string' || !hex.test(data.salt) ||
      typeof data.end !== 'string' || !Number.isFinite(Date.parse(data.end)) ||
      new Date(data.end).toISOString() !== data.end || !Array.isArray(data.rows) ||
      data.rows.length > 25_000 || Object.keys(data).length !== 3) throw new Error();
  const seen = new Set<string>();
  for (const row of data.rows) {
    if (!row || typeof row.fingerprint !== 'string' || !hex.test(row.fingerprint) ||
        typeof row.delivered !== 'boolean' || Object.keys(row).length !== 2 ||
        seen.has(row.fingerprint.toLowerCase())) throw new Error();
    seen.add(row.fingerprint.toLowerCase());
  }
  const age = Date.now() - Date.parse(data.end);
  if (age < -60_000 || age >= hour) throw new Error('expired');
  return data as Snapshot;
}

function compare(source: Snapshot, live: Snapshot) {
  if (source.end !== live.end || source.salt !== live.salt) throw new Error();
  const known = new Map(live.rows.map(row => [row.fingerprint.toLowerCase(), row.delivered]));
  let matched = 0;
  let gaps = 0;
  for (const row of source.rows) {
    const key = row.fingerprint.toLowerCase();
    if (!known.has(key)) continue;
    matched++;
    if (row.delivered && !known.get(key)) gaps++;
  }
  return { matched, missing: source.rows.length - matched, gaps, only: known.size - matched };
}

export function ParcelComparison({demo}: {demo: boolean}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [end, setEnd] = useState('');
  const [counts, setCounts] = useState<ReturnType<typeof compare>>();
  const request = useRef(0);

  function reset(value: string) {
    request.current++;
    setCode(value);
    setBusy(false);
    setError('');
    setEnd('');
    setCounts(undefined);
  }

  useEffect(() => {
    reset('');
    return () => { request.current++; };
  }, [demo]);

  useEffect(() => {
    if (!end) return;
    const timer = setTimeout(() => {
      reset('');
      setError('Code expired. Create a new code on Demo.');
    }, Math.max(0, Date.parse(end) + hour - Date.now()));
    return () => clearTimeout(timer);
  }, [end]);

  async function check() {
    reset(demo ? '' : code);
    const id = request.current;
    let source: Snapshot | undefined;
    if (!demo) {
      try {
        if (code.length > maxLength) throw new Error();
        source = snapshot(JSON.parse(code));
      } catch (e) {
        setError(e instanceof Error && e.message === 'expired'
          ? 'Code expired or dated in the future. Create a new code on Demo.'
          : 'Paste the full package comparison code from Demo.');
        return;
      }
    }
    setBusy(true);
    try {
      // The legacy rows stay in this tab. Only the random salt and window end cross to Live.
      const path = '/api/admin/health/package-snapshot/';
      const result = source
        ? await post<unknown>(path + 'os', {salt: source.salt, end: source.end})
        : await post<unknown>(path + 'legacy', {});
      if (request.current !== id) return;
      const data = snapshot(result);
      if (source) setCounts(compare(source, data));
      else setCode(JSON.stringify(data));
      setEnd(data.end);
    } catch {
      if (request.current === id) setError('Package check unavailable. Try again with a fresh code.');
    } finally {
      if (request.current === id) setBusy(false);
    }
  }

  return <LayoutStack space="related">
    <p>{demo ? 'Copy the code into this panel on Live within one hour.'
      : 'Paste the code from Demo. The two package lists are compared in this tab.'}</p>
    {(!demo || code) && <Textarea aria-label="Package comparison code" rows={3} readOnly={demo}
      spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
      placeholder="Paste the code from Demo" value={code} maxLength={maxLength}
      onFocus={event => { if (demo) event.currentTarget.select(); }}
      onChange={event => reset(event.currentTarget.value)} />}
    <Button type="button" variant="secondary" className="self-start max-w-full whitespace-normal"
      disabled={busy || (!demo && !code.trim())} onClick={check}>
      {busy ? 'Checking…' : demo ? 'Create ProTrack code' : 'Compare live packages'}
    </Button>
    {error && <p role="alert">{error}</p>}
    <div role="status">
      {end && <p>14 days ending {new Date(end).toLocaleString()}</p>}
      {counts && <LayoutStack space="tight">
        <p className="text-ink">{counts.matched} matched · {counts.missing} missing from Live · {counts.only} only in Live</p>
        <p>{counts.gaps} matched packages marked delivered in ProTrack and still open in Live.</p>
      </LayoutStack>}
    </div>
    <p>Only carrier numbers are compared. Amazon order numbers alone are excluded. This check cannot confirm phone alerts or independent discovery.</p>
  </LayoutStack>;
}
