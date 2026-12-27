import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { routerModels, routerTasks, type RouterModel, type RouterRun, type RouterSettings, type RouterStatus, type RouterTask } from '@shared/openrouter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, del, post, put } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { Field, Tag } from '../clean-kit';

const path = '/api/admin/openrouter';
const taskLabel: Record<RouterTask, string> = { products: 'Product research', tests: 'Model tests' };
function modelLabel(model: string) {
  return model.replace(/^google\//, '').split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}
const amount = (cents: number) => '$' + (cents / 100).toFixed(2);
const usage = (micros: number) => '$' + (micros / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const card = 'space-y-3 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line/70';
const note = 'text-[13px] leading-[18px] text-ink-muted';

export function useOpenRouter() {
  return useQuery<RouterStatus>({ queryKey: [path], retry: false });
}
type Connection = ReturnType<typeof useOpenRouter>;

export function OpenRouterState({ router }: { router: Connection }) {
  if (!router.data) return <Tag>{router.isError ? 'Unavailable' : 'Checking…'}</Tag>;
  if (!router.data.connected) return <Tag tone="warn">Setup needed</Tag>;
  return router.data.settings.enabled ? <Tag tone="good">Enabled</Tag> : <Tag>Paused</Tag>;
}

function ChooseModel({ id, label, value, exclude, onChange }: {
  id: string; label: string; value: RouterModel | null; exclude?: RouterModel; onChange: (next: RouterModel | null) => void;
}) {
  return (
    <Field htmlFor={id} label={label} className="min-w-0">
      <Select value={value ?? 'off'} onValueChange={v => onChange(routerModels.find(model => model === v) ?? null)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {exclude && <SelectItem value="off">None</SelectItem>}
          {routerModels.filter(model => model !== exclude).map(model =>
            <SelectItem key={model} value={model}>{modelLabel(model)}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );
}

function Limit({ id, value, label, onChange }: {
  id: string; value: number; label: string; onChange: (cents: number) => void;
}) {
  const input = <Input id={id} type="number" inputMode="decimal" required min={0} max={25} step={0.01}
    defaultValue={value / 100} onChange={event => onChange(Math.round(event.target.valueAsNumber * 100))} />;
  return label ? <Field htmlFor={id} label={label}>{input}</Field> : input;
}

function Activity({ run, expanded }: { run: RouterRun; expanded?: boolean }) {
  const { result, model } = run;
  return (
    <details open={expanded} className="min-w-0 py-2 [overflow-wrap:anywhere]">
      <DisclosureSummary className="py-0">
        <span className="font-medium">{run.query}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-muted">
          {modelLabel(model)}
          <span>{new Date(run.startedAt).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</span>
          <Tag tone={run.status === 'failed' ? 'warn' : 'muted'}>{run.status}</Tag>
          {run.costMicros !== null && <span className="ml-auto font-mono">{usage(run.costMicros)}</span>}
        </span>
      </DisclosureSummary>
      {run.error && <p className="mt-2 text-destructive">{run.error}</p>}
      {result && (
        <LayoutStack space="tight" className="mt-2 rounded-lg bg-surface-sunk p-3 text-[13px]">
          <div className="font-medium">{result.manufacturer} · {result.sku}</div>
          <p>{result.name}</p>
          <p>{result.description}</p>
          <p>Reference price {result.priceCents === null ? 'unavailable' : amount(result.priceCents)}</p>
          {result.sources.filter(url => url.startsWith('https://')).map(url =>
            <a className="block text-brand-ink underline" href={url} target="_blank" rel="noreferrer" key={url}>{url}</a>)}
        </LayoutStack>
      )}
    </details>
  );
}

function Research({ data, disabled }: { data: RouterStatus; disabled: boolean }) {
  const client = useQueryClient();
  const [query, setQuery] = useState('');
  const [compare, setCompare] = useState<RouterModel | null>(null);
  const primary = data.settings.assignments.tests.model;
  const alternate = compare === primary ? null : compare;
  const run = useMutation({
    mutationFn: async (task: RouterTask) => {
      const requestId = crypto.randomUUID();
      if (task === 'products') {
        const response = await post<{ run: RouterRun }>(path + '/research', { requestId, query: query.trim() });
        return [response.run];
      }
      const response = await post<{ runs: RouterRun[] }>(path + '/test', {
        requestId, ...(alternate ? { models: [primary, alternate] } : {}),
      });
      return response.runs;
    },
    onSettled: () => client.invalidateQueries({ queryKey: [path] }),
  });
  return (
    <div className={card}>
      <h3 className="text-[15px] font-semibold">Research and testing</h3>
      <p className={note}>New requests use OpenRouter credits. Enter only a public product name or model number.</p>
      <div className="flex gap-2">
        <Input aria-label="Product name or model number" value={query} maxLength={120}
          onChange={event => setQuery(event.target.value)} placeholder="Manufacturer and model" />
        <Button variant="secondary" disabled={disabled || run.isPending || query.trim().length < 3}
          onClick={() => run.mutate('products')}>{run.isPending && run.variables === 'products' ? 'Looking up…' : 'Look up'}</Button>
      </div>
      <LayoutRow wrap={false} className="items-end">
        <div className="min-w-0 flex-1">
          <ChooseModel id="router-comparison" label={'Compare ' + modelLabel(primary) + ' with'} value={alternate}
            exclude={primary} onChange={setCompare} />
        </div>
        <Button variant="secondary" disabled={disabled || run.isPending}
          onClick={() => run.mutate('tests')}>{run.isPending && run.variables === 'tests' ? 'Testing…' : alternate ? 'Compare' : 'Test model'}</Button>
      </LayoutRow>
      <p className={note}>Model tests use the same sample product for each model.</p>
      {run.isError && <p role="alert" className="text-destructive">{run.error instanceof ApiError ? run.error.message : 'Request failed.'}</p>}
      {run.data && <div aria-live="polite" className="grid gap-3 sm:grid-cols-2">
        {run.data.map(item => <Activity key={item.id} run={item} expanded />)}
      </div>}
    </div>
  );
}

export function OpenRouterCard({ router, connection }: { router: Connection; connection: string | null }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<RouterSettings>();
  const [key, setKey] = useState('');
  const [disconnecting, setDisconnecting] = useState(false);
  const { data } = router;
  const settings = draft ?? data?.settings;
  const action = useMutation({
    mutationFn: async (intent: 'save' | 'connect' | 'check' | 'disconnect') => {
      if (intent === 'connect') {
        const { url } = await post<{ url: string }>(path + '/connect');
        const target = new URL(url);
        if (target.origin !== 'https://openrouter.ai') throw new Error('Invalid authorization URL');
        window.location.assign(target.href);
        return;
      }
      if (intent === 'check') return post<RouterStatus>(path + '/check');
      if (intent === 'disconnect') return del<RouterStatus>(path);
      return put<RouterStatus>(path, { settings, ...(key.trim() && { apiKey: key.trim() }) });
    },
    onSuccess: (result, intent) => {
      if (!result) return;
      client.setQueryData([path], result);
      setDraft(undefined);
      setKey('');
      setDisconnecting(false);
      toast({ title: intent === 'check' ? 'Connection checked' : intent === 'disconnect' ? 'OpenRouter disconnected' : 'OpenRouter settings saved' });
    },
  });
  if (!data || !settings) {
    return <div className={card}>{router.isError
      ? <p role="alert">OpenRouter settings unavailable. <Button size="sm" variant="link" onClick={() => router.refetch()}>Retry</Button></p>
      : <p role="status">Loading OpenRouter settings…</p>}</div>;
  }

  const dirty = Boolean(draft || key.trim());
  const canUse = data.connected || Boolean(key.trim());
  function updateTask(task: RouterTask, patch: Partial<RouterSettings['assignments'][RouterTask]>) {
    if (!settings) return;
    const next = { ...settings.assignments[task], ...patch };
    if (next.model === next.fallback) next.fallback = null;
    setDraft({ ...settings, assignments: { ...settings.assignments, [task]: next } });
  }
  return (
    <LayoutStack space="section" data-testid="card-openrouter">
      <form onSubmit={event => { event.preventDefault(); action.mutate('save'); }}
        onReset={() => { setDraft(undefined); setKey(''); action.reset(); }}>
        <fieldset disabled={action.isPending} className={card} data-glass-off>
          <LayoutRow>
            <h2 className="text-base font-semibold">OpenRouter</h2>
            <OpenRouterState router={router} />
            {data.connected && <Button type="button" size="sm" variant="secondary" className="ml-auto"
              disabled={dirty} onClick={() => action.mutate('check')}><RefreshCw />Check connection</Button>}
          </LayoutRow>
          {connection === 'error' && !data.connected && <p role="alert" className="text-destructive">Couldn’t connect OpenRouter. Retry or enter an API key.</p>}
          {!data.connected && <>
            <p className={note}>Connect to research missing products and compare models. Connecting enables OpenRouter with the limits below.</p>
            <Button type="button" disabled={dirty} onClick={() => action.mutate('connect')}>Connect OpenRouter <ArrowUpRight /></Button>
          </>}
          {data.connected && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
              {[
                ['Account credits', data.creditsCents === null ? 'Unavailable' : amount(data.creditsCents)],
                ['Key limit remaining', data.remainingCents === null ? 'Unavailable' : amount(data.remainingCents)],
                ['Spent this month', usage(data.spentMicros)],
                ['Reserved', usage(data.reservedMicros)],
              ].map(([title, value]) => <div key={title}><dt className={note}>{title}</dt><dd className="font-medium">{value}</dd></div>)}
            </dl>
          )}
          <details className="text-sm">
            <DisclosureSummary className="py-0 text-brand-ink">{data.connected ? 'Manage API key' : 'Enter an API key instead'}</DisclosureSummary>
            <LayoutStack space="related" className="mt-2">
              <Input aria-label="OpenRouter API key" type="password" autoComplete="new-password" spellCheck={false} value={key}
                onChange={event => setKey(event.target.value)} placeholder="sk-or-…" />
              {data.connected && !disconnecting && <Button className="self-start" type="button" size="sm" variant="destructive"
                onClick={() => setDisconnecting(true)}>Disconnect</Button>}
              {disconnecting && <LayoutRow>
                <Button type="button" variant="outline" size="sm" onClick={() => setDisconnecting(false)}>Cancel</Button>
                <Button type="button" variant="destructive" size="sm" onClick={() => action.mutate('disconnect')}>Disconnect OpenRouter</Button>
              </LayoutRow>}
            </LayoutStack>
          </details>
          <LayoutRow wrap={false} className="justify-between border-t border-line pt-3">
            <Label htmlFor="openrouter-enabled">Enable OpenRouter</Label>
            <Switch id="openrouter-enabled" checked={settings.enabled} disabled={!canUse || action.isPending}
              onCheckedChange={enabled => setDraft({ ...settings, enabled })} />
          </LayoutRow>
          <LayoutRow wrap={false} className="justify-between">
            <div>
              <Label htmlFor="openrouter-zdr">Zero retention for model requests</Label>
              <p className={note}>Web searches use Exa, which has its own retention policy.</p>
            </div>
            <Switch id="openrouter-zdr" checked={settings.zdr} onCheckedChange={zdr => setDraft({ ...settings, zdr })} />
          </LayoutRow>
          <LayoutRow wrap={false} space="section" className="justify-between">
            <Label htmlFor="openrouter-limit">Monthly spending limit ($)</Label>
            <div className="w-24"><Limit id="openrouter-limit" key={data.settings.monthlyLimitCents} value={data.settings.monthlyLimitCents} label=""
              onChange={monthlyLimitCents => setDraft({ ...settings, monthlyLimitCents })} /></div>
          </LayoutRow>
          {routerTasks.map(task => {
            const assigned = settings.assignments[task];
            return <LayoutStack space="related" className="border-t border-line pt-3" key={task}>
              <LayoutRow wrap={false} className="justify-between">
                <h3 className="font-semibold">{taskLabel[task]}</h3>
                <span className={note}>{usage(data.taskSpentMicros[task])} used or reserved</span>
              </LayoutRow>
              <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-2 sm:grid-cols-[1fr_1fr_7rem]">
                <ChooseModel id={task + '-model'} label="Model" value={assigned.model}
                  onChange={model => model && updateTask(task, { model })} />
                <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1">
                  <ChooseModel id={task + '-fallback'} label="Fallback" value={assigned.fallback} exclude={assigned.model}
                    onChange={fallback => updateTask(task, { fallback })} />
                </div>
                <div className="col-start-2 row-start-1 sm:col-start-3">
                  <Limit id={task + '-limit'} label="Limit ($)" key={data.settings.assignments[task].limitCents} value={data.settings.assignments[task].limitCents}
                    onChange={limitCents => updateTask(task, { limitCents })} />
                </div>
              </div>
            </LayoutStack>;
          })}
          {action.isError && <p role="alert" className="text-destructive">{action.error instanceof ApiError ? action.error.message : 'Couldn’t update OpenRouter.'}</p>}
          <div className="flex justify-end gap-2">
            {dirty && <Button type="reset" variant="outline">Cancel</Button>}
            <Button type="submit" disabled={!dirty || (settings.enabled && !canUse)} variant={dirty ? 'default' : 'secondary'}>Save settings</Button>
          </div>
        </fieldset>
      </form>
      {data.connected && data.settings.enabled && <Research data={data} disabled={dirty || action.isPending} />}
      {data.history.length > 0 && <section className={card}>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Recent activity</h3>
          <Button variant="ghost" size="sm" onClick={() => router.refetch()} disabled={router.isFetching}><RefreshCw /> Refresh</Button>
        </div>
        <div className="divide-y divide-line">{data.history.map(run => <Activity run={run} key={run.id} />)}</div>
      </section>}
    </LayoutStack>
  );
}
