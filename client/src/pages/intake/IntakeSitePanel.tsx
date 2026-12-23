import { useState } from 'react';
import { Link } from 'wouter';
import { CheckCircle2, MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { IntakeSite } from '@shared/intake/site';

export function IntakeSitePanel({ site, customerId, canEdit, formAddress, confirm, start, refresh }: {
  site: IntakeSite;
  customerId: string | null;
  canEdit: boolean;
  formAddress?: string;
  confirm: (propertyId: string) => Promise<void>;
  start: () => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const [choice, setChoice] = useState(site.currentId ?? '');
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState('');
  const work = async (fn: () => Promise<void>) => {
    setError('');
    try { await fn(); } catch (err) {
      setChecked(false);
      setError(err instanceof Error ? err.message : 'Open this intake again to check the property.');
    }
  };
  const job = site.jobId ? '/projects/' + site.jobId : null;
  const current = site.state === 'current';
  const unresolved = site.state === 'unresolved';
  if (current) return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 rounded-lg bg-secondary px-3 py-2 text-sm" data-testid="intake-site-current">
      <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="flex-1 [overflow-wrap:anywhere]">{site.address ?? 'Site confirmed'}</span>
      {job && <Link className="inline-flex min-h-10 items-center text-primary hover:underline" href={job + '?tab=documents'}>Job documents</Link>}
    </div>
  );
  const headline = unresolved ? 'Match the installation site' : site.readOnly ? 'Earlier site intake' : 'Check the installation site';
  const reason = unresolved
    ? site.choices ? 'Choose the property for this job and intake.' : site.hasContract ? 'Confirm the installation site in Kickoff before using this intake.' : 'Have a project manager check the job property.'
    : site.readOnly ? 'These answers remain in the job history. Start a separate intake for the current property.'
    : site.canConfirm ? 'Compare the answers with the job property before confirming.' : 'A project manager must confirm that these answers cover this property.';
  return (
    <section aria-label="Intake site" className="mb-5 flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]" data-testid="intake-site-review">
      <div className="flex items-center gap-2 font-semibold"><MapPin className="size-4 shrink-0 text-primary" aria-hidden />{headline}</div>
      <p>{reason}</p>
      {(site.address || site.priorAddress || formAddress) && (
        <dl className="flex flex-col gap-1">
          {site.address && <div><dt className="inline text-muted-foreground">Job property </dt><dd className="inline font-medium">{site.address}</dd></div>}
          {site.priorAddress && <div><dt className="inline text-muted-foreground">Original site </dt><dd className="inline">{site.priorAddress}</dd></div>}
          {formAddress && formAddress !== site.priorAddress && <div><dt className="inline text-muted-foreground">On this form </dt><dd className="inline">{formAddress}</dd></div>}
        </dl>
      )}
      {site.choices && (
        <RadioGroup aria-label="Job property" value={choice} onValueChange={id => { setChoice(id); setChecked(false); }}>
          {site.choices.map(c => (
            <label key={c.id} className="flex min-h-11 items-center gap-3 rounded-lg bg-secondary px-3 py-2">
              <RadioGroupItem value={c.id} className="shrink-0" />{c.address}
            </label>
          ))}
        </RadioGroup>
      )}
      <p className="text-muted-foreground">{site.linkHeld ? 'The old private link is on hold.' : 'Private links are off.'} Confirm the site before creating a new link.</p>
      {site.canConfirm && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <Checkbox checked={checked} disabled={!choice} onCheckedChange={v => setChecked(v === true)} />
          I verified these answers are for this property.
        </label>
      )}
      {error && <div role="alert" className="text-destructive">{error} <Button variant="link" onClick={() => void work(refresh)}>Refresh intake</Button></div>}
      <div className="flex flex-wrap items-center gap-2">
        {site.canConfirm && <Button disabled={!choice || !checked} onClick={() => void work(() => confirm(choice))} className="min-h-11">
          {site.choices ? 'Confirm job and intake' : 'Confirm site'}
        </Button>}
        {job && unresolved && site.hasContract && <Button asChild className="min-h-11"><Link href={job + '?tab=kickoff'}>Open Kickoff</Link></Button>}
        {job && customerId && unresolved && !site.hasContract && !site.choices && (
          <Button asChild className="min-h-11" variant="outline"><Link href={'/customers/' + customerId}>Review customer properties</Link></Button>
        )}
        {canEdit && job && (site.currentId || (site.readOnly && !site.hasContract)) && <Button variant={site.canConfirm ? 'outline' : 'default'} className="min-h-11" onClick={() => void work(start)}>Start new intake</Button>}
        {job && <Button variant="link" asChild className="min-h-11"><Link href={job + '?tab=documents'}>Job documents</Link></Button>}
      </div>
    </section>
  );
}
