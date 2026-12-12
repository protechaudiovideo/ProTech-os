// Admin → Business rules (plan 4.2, SPN-030..033): one page for the rules the app and GrokBot follow
// (rates, payment terms, ship-to, PO naming, vendor routing, approvals, order timing, card split, who sees
// what). Each section is edited on its own; the server validates it and records every change in the audit log.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Pencil, Plus, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, put } from '@/lib/api';
import { BUSINESS_RULE_KEYS, BUSINESS_RULE_TITLES, type BusinessRuleKey, type BusinessRules } from '@shared/business-rules';
import { PageHeader } from '../main';
import { AdminNav } from './nav';

interface RulesResponse { rules: Partial<BusinessRules>; meta: { defaults: BusinessRuleKey[]; updatedAt: Partial<Record<BusinessRuleKey, string>> }; canEdit: boolean }

const LABELS: Record<string, string> = {
  standardCents: 'Standard rate (per hour)', standardLabel: 'Standard rate applies to', withAlmanCents: 'Rate with Alman (per hour)', withAlmanLabel: 'Alman rate applies to',
  changeOrderPerTechCents: 'Change-order labor (per technician per hour)', wholeHome: 'Whole-home schedule', neverFullUpfront: 'Never 100% upfront',
  primary: 'Delivery address', line1: 'Street', line2: 'Street (line 2)', postalCode: 'ZIP', siteOptionLabel: 'Client-site option name', siteOptionEnabled: 'Offer the client-site option',
  rules: 'Rules, in order', businessExpensesLabel: 'Name for orders not for a job', routes: 'Routes', items: 'Items', steps: 'Vendors, in order',
  autoApproveWhenAll: 'Approved automatically when all of these hold', otherwiseApprover: 'Otherwise approved by', neverWithoutApproval: 'Always needs approval',
  standardDaysBefore: 'Standard orders (days before install)', courierDaysBefore: 'Courier to site (days before install)', recheckDaysBefore: 'Recheck (days before install)',
  thresholdCents: 'Split orders above', field: 'Technicians see', projectManager: 'Project manager sees', milestones: 'Milestones', percent: 'Percent',
};
const label = (k: string) => LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: cents % 100 ? 2 : 0 });

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export function BusinessRulesPage() {
  const { data, isLoading } = useQuery<RulesResponse>({ queryKey: ['/api/business-rules'] });
  const [editing, setEditing] = useState<BusinessRuleKey | null>(null);
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Business rules" description="The rules ProTech OS and GrokBot follow. Change them here, not in Notion or bot prompts; every change is recorded." />
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-4">
          {BUSINESS_RULE_KEYS.filter((k) => data.rules[k] !== undefined).map((k) => (
            <Card key={k} data-testid={`card-rule-${k}`}>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-3">
                <div>
                  <CardTitle className="text-base">{BUSINESS_RULE_TITLES[k].title}</CardTitle>
                  <CardDescription>
                    {BUSINESS_RULE_TITLES[k].description}{' '}
                    {data.meta.defaults.includes(k) ? <span>(default)</span> : data.meta.updatedAt[k] ? <span>(changed {new Date(data.meta.updatedAt[k]!).toLocaleDateString()})</span> : null}
                  </CardDescription>
                </div>
                {data.canEdit && editing !== k && (
                  <Button variant="outline" size="sm" onClick={() => setEditing(k)} data-testid={`button-edit-rule-${k}`}><Pencil /> Edit</Button>
                )}
              </CardHeader>
              <CardContent>
                {editing === k
                  ? <RuleEditor ruleKey={k} value={data.rules[k] as unknown as Json} isDefault={data.meta.defaults.includes(k)} onDone={() => setEditing(null)} />
                  : <RuleView value={data.rules[k] as unknown as Json} />}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
    </>
  );
}

function RuleView({ value, depth = 0 }: { value: Json; depth?: number }) {
  if (value === null || typeof value !== 'object') return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) return <ul className="list-disc space-y-0.5 pl-5">{value.map((v, i) => <li key={i}>{String(v)}</li>)}</ul>;
    return <div className="space-y-2">{value.map((v, i) => <div key={i} className="rounded-md border p-2"><RuleView value={v} depth={depth + 1} /></div>)}</div>;
  }
  return (
    <dl className={depth === 0 ? 'grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2' : 'grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2'}>
      {Object.entries(value).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => (
        <div key={k} className={typeof v === 'object' ? 'sm:col-span-2' : undefined}>
          <dt className="text-xs text-muted-foreground">{label(k)}</dt>
          <dd className="mt-0.5 break-words" data-testid={`rule-value-${k}`}>
            {typeof v === 'number' && k.endsWith('Cents') ? dollars(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : k === 'percent' ? `${v}%` : <RuleView value={v} depth={depth + 1} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function RuleEditor({ ruleKey, value, isDefault, onDone }: { ruleKey: BusinessRuleKey; value: Json; isDefault: boolean; onDone: () => void }) {
  const [draft, setDraft] = useState<Json>(() => structuredClone(value));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();
  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['/api/business-rules'] });
      toast({ title: done });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <Field name={ruleKey} value={draft} onChange={setDraft} root />
      {error && <p className="text-sm text-destructive" data-testid="text-rule-error">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        {!isDefault ? (
          <Button variant="ghost" disabled={busy} onClick={() => run(() => del(`/api/business-rules/${ruleKey}`), 'Back to the default')}><RotateCcw /> Use default</Button>
        ) : <span />}
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onDone}>Cancel</Button>
          <Button disabled={busy} onClick={() => run(() => put(`/api/business-rules/${ruleKey}`, clean(draft)), 'Saved')} data-testid={`button-save-rule-${ruleKey}`}>Save</Button>
        </div>
      </div>
    </div>
  );
}

/** A form field for any part of a rule, by the shape of its value. */
function Field({ name, value, onChange, root }: { name: string; value: Json; onChange: (v: Json) => void; root?: boolean }) {
  const id = `rule-${name}`;
  if (typeof value === 'boolean') {
    return (
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>{label(name)}</span>
        <Switch checked={value} onCheckedChange={onChange} data-testid={`switch-${name}`} />
      </label>
    );
  }
  if (typeof value === 'number') {
    const cents = name.endsWith('Cents');
    return (
      <label className="block space-y-1 text-sm">
        <span className="text-xs text-muted-foreground">{label(name)}{cents ? ' ($)' : ''}</span>
        <Input
          id={id}
          type="number"
          min={0}
          step={cents ? '0.01' : '1'}
          defaultValue={cents ? value / 100 : value}
          onChange={(e) => onChange(e.target.value === '' ? 0 : cents ? Math.round(Number(e.target.value) * 100) : Number(e.target.value))}
          data-testid={`input-${name}`}
        />
      </label>
    );
  }
  if (typeof value === 'string') {
    return (
      <label className="block space-y-1 text-sm">
        <span className="text-xs text-muted-foreground">{label(name)}</span>
        {value.length > 80 || name === 'notes' || name === 'note'
          ? <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} data-testid={`input-${name}`} />
          : <Input value={value} onChange={(e) => onChange(e.target.value)} data-testid={`input-${name}`} />}
      </label>
    );
  }
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v === 'string')) {
      return (
        <label className="block space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">{label(name)} (one per line)</span>
          <Textarea value={(value as string[]).join('\n')} rows={Math.max(2, value.length)} onChange={(e) => onChange(e.target.value.split('\n'))} data-testid={`input-${name}`} />
        </label>
      );
    }
    const template = value[0];
    return (
      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-muted-foreground">{label(name)}</legend>
        {value.map((v, i) => (
          <div key={i} className="flex gap-2 rounded-md border p-3">
            <div className="min-w-0 flex-1"><Field name={`${name}-${i}`} value={v} onChange={(nv) => onChange(value.map((x, j) => (j === i ? nv : x)))} /></div>
            <Button variant="ghost" size="icon" aria-label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}><Minus /></Button>
          </div>
        ))}
        {template && typeof template === 'object' && (
          <Button variant="outline" size="sm" onClick={() => onChange([...value, blank(template)])}><Plus /> Add</Button>
        )}
      </fieldset>
    );
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    return (
      <div className={root ? 'grid gap-3 sm:grid-cols-2' : 'grid gap-3 sm:grid-cols-2'}>
        {entries.map(([k, v]) => (
          <div key={k} className={typeof v === 'object' && v !== null ? 'sm:col-span-2' : undefined}>
            {typeof v === 'object' && v !== null && !Array.isArray(v) && <div className="mb-1 text-xs font-medium text-muted-foreground">{label(k)}</div>}
            <Field name={k} value={v} onChange={(nv) => onChange({ ...value, [k]: nv })} />
          </div>
        ))}
      </div>
    );
  }
  return null;
}

function blank(v: Json): Json {
  if (typeof v === 'string') return '';
  if (typeof v === 'number') return 0;
  if (typeof v === 'boolean') return false;
  if (Array.isArray(v)) return v.length && typeof v[0] === 'string' ? [''] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)]));
  return null;
}

/** Drops empty lines from lists of text before saving. */
function clean(v: Json): Json {
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.trim()).filter(Boolean) : v.map(clean);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  return v;
}
