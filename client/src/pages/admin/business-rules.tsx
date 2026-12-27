import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
// Admin → Business rules (plan 4.2, SPN-030..033): one page for the rules the app and GrokBot follow
// (rates, payment terms, ship-to, PO naming, vendor routing, approvals, order timing, card split, who sees
// what). Each section is edited on its own; the server validates it and records every change in the audit log.
import { LoadError } from '@/components/load-error';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { Button } from '@/components/ui/button';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, del, put } from '@/lib/api';
import { BUSINESS_RULE_KEYS, BUSINESS_RULE_TITLES, type BusinessRuleKey, type BusinessRules } from '@shared/business-rules';
import { PageHeader } from '../main';
import { Tag } from '../clean-kit';
import { AdminNav, useSettingsOrder } from './nav';

interface RulesResponse { rules: Partial<BusinessRules>; meta: { defaults: BusinessRuleKey[]; updatedAt: Partial<Record<BusinessRuleKey, string>> }; canEdit: boolean }

const LABELS: Record<string, string> = {
  standardCents: 'Standard rate (per hour)', standardLabel: 'Standard rate applies to', withAlmanCents: 'Rate with Alman (per hour)', withAlmanLabel: 'Alman rate applies to',
  changeOrderTechnicianCents: 'Change orders',
  changeOrderPerTechCents: 'Service fallback (per tech hour)',
  newConstruction: 'New construction', wholeHome: 'Legacy whole-home schedule (saved proposals)', neverFullUpfront: 'Never 100% upfront',
  primary: 'Delivery address', line1: 'Street', line2: 'Street (line 2)', postalCode: 'ZIP', siteOptionLabel: 'Client-site option name', siteOptionEnabled: 'Offer the client-site option',
  rules: 'Naming guidance', businessExpensesLabel: 'Name for orders not for a job', routes: 'Routes', items: 'Items', steps: 'Vendors, in order',
  autoApproveWhenAll: 'Approved automatically when all of these hold', otherwiseApprover: 'Otherwise approved by', neverWithoutApproval: 'Always needs approval',
  standardDaysBefore: 'Standard orders (days before install)', courierDaysBefore: 'Courier to site (days before install)', recheckDaysBefore: 'Recheck (days before install)',
  thresholdCents: 'Split orders above', field: 'Technicians see', projectManager: 'Project manager sees', milestones: 'Milestones', percent: 'Percent',
};
const label = (k: string) => LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: cents % 100 ? 2 : 0 });

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

// Some fields are guidance for people and agents. Describe the effective controls
// separately so an edit to prose never looks like a permission or approval change.
const RULE_USE: Partial<Record<BusinessRuleKey, { label: string; detail: ReactNode }>> = {
  purchaseApproval: {
    label: 'Policy reference',
    detail: <>This text describes approval policy. Order checks and <Link href="/purchasing/settings" className="underline">Purchasing limits</Link> determine which orders need approval.</>,
  },
  visibility: {
    label: 'Policy reference',
    detail: <>Editing this description leaves access unchanged. <Link href="/admin/roles" className="underline">Roles</Link> and the server’s access checks control what people can see.</>,
  },
  poNaming: {
    label: 'Guidance and default',
    detail: 'Purchasing builds PO names from the customer or company. The naming guidance is for reference. The fallback name is used for business expenses.',
  },
  cardSplit: {
    label: 'Order instructions',
    detail: 'At or above this amount, use the rewards card for the full vendor charge including tax and shipping. Terms accounts keep their terms. No card is charged here.',
  },
  orderTiming: {
    label: 'Shared timing',
    detail: <>Purchasing and <Link href="/admin/automations" className="underline">Automations</Link> use these same timing values.</>,
  },
  laborRates: {
    label: 'Shared rates',
    detail: 'The service fallback also applies to older per-tech drafts.',
  },
};

export function BusinessRulesPage() {
  const order = useSettingsOrder();
  const { data, isLoading, error, refetch } = useQuery<RulesResponse>({ queryKey: ['/api/business-rules'] });
  const [editing, setEditing] = useState<BusinessRuleKey | null>(null);
  return (
    <>
    <AdminNav />
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Business rules" description="Company defaults and policy notes for the team and GrokBot. Each change is recorded." />
      {error && !data ? <LoadError label="business rules" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <LayoutStack space="section">
          {BUSINESS_RULE_KEYS.filter((k) => data.rules[k] !== undefined).sort(order).map((k) => (
            <section key={k} className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-rule-${k}`}>
              <LayoutRow wrap={false} className="items-start justify-between px-4 pb-2 pt-3 max-sm:[&>div]:min-w-0 max-sm:[&>button]:shrink-0">
                <div>
                  <LayoutRow>
                    <h2 className="text-[15px] font-semibold leading-5">{BUSINESS_RULE_TITLES[k].title}</h2>
                    <Tag tone={RULE_USE[k]?.label === 'Policy reference' ? 'warn' : 'info'}>{RULE_USE[k]?.label ?? 'Workflow default'}</Tag>
                  </LayoutRow>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">
                    {RULE_USE[k]?.detail ?? BUSINESS_RULE_TITLES[k].description}{' '}
                    {data.meta.defaults.includes(k) ? <span>(default)</span> : data.meta.updatedAt[k] ? <span>(changed {new Date(data.meta.updatedAt[k]!).toLocaleDateString()})</span> : null}
                  </p>
                </div>
                {data.canEdit && editing !== k && (
                  <Button variant="outline" size="sm" onClick={() => setEditing(k)} data-testid={`button-edit-rule-${k}`}><EditIcon /> Edit</Button>
                )}
              </LayoutRow>
              <div className="px-4 pb-3">
                {editing === k
                  ? <RuleEditor ruleKey={k} value={data.rules[k] as unknown as Json} isDefault={data.meta.defaults.includes(k)} onDone={() => setEditing(null)} />
                  : <RuleView value={data.rules[k] as unknown as Json} />}
              </div>
            </section>
          ))}
        </LayoutStack>
      )}
    </div>
    </>
  );
}

// Keep the two fixed settings together without changing the values sent on save.
function displayEntries(value: Record<string, Json>) {
  const { changeOrderTechnicianCents: rate, changeOrderTechnicianCap: cap } = value;
  if (typeof rate !== 'number' || typeof cap !== 'number') return Object.entries(value);
  const { changeOrderTechnicianCap: _, ...other } = value;
  return Object.entries({ ...other, changeOrderTechnicianCents: `${dollars(rate)}/hr per tech · max ${cap}` });
}

function RuleView({ value, depth = 0 }: { value: Json; depth?: number }) {
  if (value === null || typeof value !== 'object') return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) return <ul className="list-disc space-y-0.5 pl-5">{value.map((v, i) => <li key={i}>{String(v)}</li>)}</ul>;
    return <LayoutStack space="related">{value.map((v, i) => <div key={i} className="rounded-lg bg-surface-sunk/60 p-2"><RuleView value={v} depth={depth + 1} /></div>)}</LayoutStack>;
  }
  return (
    <dl className={depth === 0 ? 'grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2' : 'grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2'}>
      {displayEntries(value).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => (
        <div key={k} className={typeof v === 'object' || (typeof v === 'string' && v.length > 48) ? 'sm:col-span-2 [overflow-wrap:anywhere]' : 'min-w-0 max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3 max-sm:[&>dd]:max-w-[60%] max-sm:[&>dd]:text-right max-sm:[overflow-wrap:anywhere]'}>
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
    <LayoutStack space="section">
      <Field name={ruleKey} value={draft} onChange={setDraft} root />
      {error && <p className="text-sm text-destructive" data-testid="text-rule-error">{error}</p>}
      <LayoutRow className="justify-between">
        {!isDefault ? (
          <Button variant="ghost" disabled={busy} onClick={() => run(() => del(`/api/business-rules/${ruleKey}`), 'Back to the default')}><RotateCcw /> Use default</Button>
        ) : <span />}
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onDone}>Cancel</Button>
          <Button disabled={busy} onClick={() => run(() => put(`/api/business-rules/${ruleKey}`, clean(draft)), 'Saved')} data-testid={`button-save-rule-${ruleKey}`}>Save</Button>
        </div>
      </LayoutRow>
    </LayoutStack>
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
  if (name === 'changeOrderTechnicianCents' && typeof value === 'string') {
    return (
      <label className={fieldLabelClass}>
        <span className="text-xs text-muted-foreground">{label(name)} · Fixed</span>
        <Input id={id} variant="readout" value={value} />
      </label>
    );
  }
  if (typeof value === 'number') {
    const cents = name.endsWith('Cents');
    return (
      <label className={fieldLabelClass}>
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
      <label className={fieldLabelClass}>
        <span className="text-xs text-muted-foreground">{label(name)}</span>
        {name === 'due' || value.length > 80 || name === 'notes' || name === 'note'
          ? <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} data-testid={`input-${name}`} />
          : <Input value={value} onChange={(e) => onChange(e.target.value)} data-testid={`input-${name}`} />}
      </label>
    );
  }
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v === 'string')) {
      return (
        <label className={fieldLabelClass}>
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
          <div key={i} className="flex flex-col gap-1 rounded-lg bg-surface-sunk/60 p-3 sm:flex-row sm:gap-2">
            <div className="min-w-0 flex-1"><Field name={`${name}-${i}`} value={v} onChange={(nv) => onChange(value.map((x, j) => (j === i ? nv : x)))} /></div>
            <Button variant="ghost" className="self-end sm:self-start" aria-label={`Remove ${label(name)} row ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><Minus /> Remove</Button>
          </div>
        ))}
        {template && typeof template === 'object' && (
          <Button variant="outline" size="sm" onClick={() => onChange([...value, blank(template)])}><Plus /> Add</Button>
        )}
      </fieldset>
    );
  }
  if (value && typeof value === 'object') {
    const entries = displayEntries(value);
    return (
      <div className={!root && name.startsWith('milestones-') ? 'grid grid-cols-[minmax(0,1fr)_5rem] gap-2' : 'grid gap-3 sm:grid-cols-2'}>
        {entries.map(([k, v]) => (
          <div key={k} className={/notes?/i.test(k) ? 'col-span-full min-w-0 rounded-lg bg-muted p-2' : k === 'due' ? 'col-span-full min-w-0' : typeof v === 'object' && v !== null ? 'sm:col-span-2' : 'min-w-0'}>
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
