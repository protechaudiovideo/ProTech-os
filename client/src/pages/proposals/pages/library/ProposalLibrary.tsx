// Proposals library (Ben's decisions D-01, D-02, D-03, D-17): named labor rates, payment options and
// service plans that proposals pick from. Built with Fieldline's own components so it matches its pages.
import { Table } from '@/components/ui/table';
import { Archive, Plus, RotateCcw } from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import { useState } from 'react';
import { formatBps, formatCents } from '@shared/proposals/money';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { validatePaymentSchedule } from '@shared/proposals/calc';
import type { LibraryItem, LibraryKind } from '@shared/proposals/proposalLibrary';
import type { Milestone } from '@shared/proposals/schemas';
import { Badge, Banner, Button, Checkbox, Dialog, EmptyState, Field, IssueList, PageHeader, Textarea, useToast } from '../../components/ui';
import { CommitText, MoneyInput } from '../../components/quote/inputs';
import { errorMessage } from '../../lib/api';
import { atLeast, useProposalsLevel } from '../../lib/protech';
import { useCommand, useWorkspace } from '../../lib/workspace';
import { ScheduleEditor } from '../quotes/editor/sections';

type Draft =
  | { id?: string; kind: 'labor_rate'; name: string; isDefault: boolean; data: { rateCents: number; costCents: number } }
  | { id?: string; kind: 'payment_option'; name: string; isDefault: boolean; data: { milestones: Milestone[] } }
  | { id?: string; kind: 'service_plan'; name: string; isDefault: boolean; data: { description: string; monthlyCents: number; annualCents: number; terms: string } };

const NEW: Record<LibraryKind, () => Draft> = {
  labor_rate: () => ({ kind: 'labor_rate', name: '', isDefault: false, data: { rateCents: QUOTE_DEFAULTS.laborRateCents, costCents: QUOTE_DEFAULTS.laborCostCents } }),
  payment_option: () => ({ kind: 'payment_option', name: '', isDefault: false, data: { milestones: QUOTE_DEFAULTS.paymentSchedule.map((m) => ({ ...m })) } }),
  service_plan: () => ({ kind: 'service_plan', name: '', isDefault: false, data: { description: '', monthlyCents: 0, annualCents: 0, terms: '' } }),
};

const SECTIONS: { kind: LibraryKind; title: string; sub: string; defaultLabel: string; need: 'edit' | 'manage' }[] = [
  { kind: 'labor_rate', title: 'Labor rates', sub: 'Hourly rates a proposal or a line can use. Admins manage them.', defaultLabel: 'Default for new proposals', need: 'manage' },
  { kind: 'payment_option', title: 'Payment options', sub: 'Milestone splits that total 100%. A proposal picks one and can still adjust it.', defaultLabel: 'Default for new proposals', need: 'edit' },
  { kind: 'service_plan', title: 'Service plans', sub: 'Support plans with a monthly and an annual price, added to proposals from here.', defaultLabel: 'Add to new proposals', need: 'edit' },
];

function summary(i: LibraryItem): string {
  if (i.kind === 'labor_rate') return `${formatCents(i.data.rateCents)}/h · cost ${formatCents(i.data.costCents)}/h`;
  if (i.kind === 'payment_option') return i.data.milestones.map((m) => `${m.label} ${formatBps(m.basisPoints)}`).join(' · ');
  return `${formatCents(i.data.monthlyCents)}/month${i.data.annualCents ? ` · ${formatCents(i.data.annualCents)}/year` : ''}`;
}

export default function ProposalLibrary() {
  const ws = useWorkspace().data!;
  const level = useProposalsLevel();
  const { run, pending } = useCommand();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null);

  const save = async () => {
    if (!draft) return;
    setError(null);
    try {
      await run({ type: 'library.save', item: draft });
      toast.show({ kind: 'success', message: `${draft.name} saved` });
      setDraft(null);
    } catch (e) {
      setError(e);
    }
  };
  const retire = async (i: LibraryItem, retired: boolean) => {
    try {
      await run({ type: 'library.retire', itemId: i.id, kind: i.kind, retired });
      toast.show({ kind: 'success', message: `${i.name} ${retired ? 'retired' : 'restored'}` });
    } catch (e) {
      toast.show({ kind: 'error', message: errorMessage(e) });
    }
  };

  const scheduleIssues = draft?.kind === 'payment_option' ? validatePaymentSchedule(draft.data.milestones) : [];

  return (
    <div className="stack-l" style={{ maxWidth: 1000 }}>
      <PageHeader title="Proposal library" sub="Labor rates, payment options and service plans your team picks from. A proposal keeps what it picked, so editing the library never reprices an existing proposal." />
      {SECTIONS.map((s) => {
        const items = ws.library.filter((i) => i.kind === s.kind);
        const canEdit = atLeast(level, s.need);
        return (
          <section key={s.kind} className="card" aria-labelledby={`lib-${s.kind}`} data-testid={`library-${s.kind}`}>
            <div className="card-head">
              <div>
                <h2 id={`lib-${s.kind}`}>{s.title}</h2>
                <p className="xs muted">{s.sub}</p>
              </div>
              {canEdit && (
                <Button size="s" variant="primary" icon={<Plus aria-hidden />} onClick={() => { setError(null); setDraft(NEW[s.kind]()); }}>
                  {s.kind === 'labor_rate' ? 'Add rate' : s.kind === 'payment_option' ? 'Add payment option' : 'Add plan'}
                </Button>
              )}
            </div>
            {items.length === 0 ? (
              <EmptyState title={`No ${s.title.toLowerCase()} yet`}>
                {s.kind === 'labor_rate' ? `New proposals use ${formatCents(QUOTE_DEFAULTS.laborRateCents)}/h until a default rate is set.` : s.kind === 'payment_option' ? 'New proposals use 50% / 40% / 10% until a default option is set.' : 'Plans can still be typed into a proposal.'}
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <Table layout="directory">
                  <tbody>
                    {items.map((i) => (
                      <tr key={i.id} className={i.retiredAt ? 'muted' : ''}>
                        <td style={{ fontWeight: 650 }}>
                          {i.name} {i.isDefault && <Badge tone="primary">{s.kind === 'service_plan' ? 'On new proposals' : 'Default'}</Badge>} {i.retiredAt && <Badge>Retired</Badge>}
                        </td>
                        <td className="small">{summary(i)}</td>
                        <td className="r" style={{ whiteSpace: 'nowrap' }}>
                          {canEdit && !i.retiredAt && (
                            <Button size="s" variant="ghost" icon={<EditIcon />} onClick={() => { setError(null); setDraft({ id: i.id, kind: i.kind, name: i.name, isDefault: i.isDefault, data: structuredClone(i.data) } as Draft); }}>
                              Edit
                            </Button>
                          )}
                          {canEdit && (
                            <Button size="s" variant="ghost" icon={i.retiredAt ? <RotateCcw aria-hidden /> : <Archive aria-hidden />} onClick={() => retire(i, !i.retiredAt)}>
                              {i.retiredAt ? 'Restore' : 'Retire'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </section>
        );
      })}

      <Dialog
        open={!!draft}
        onOpenChange={(o) => !o && setDraft(null)}
        wide={draft?.kind === 'payment_option'}
        title={draft ? `${draft.id ? 'Edit' : 'New'} ${SECTIONS.find((s) => s.kind === draft.kind)!.title.toLowerCase().replace(/s$/, '')}` : ''}
        footer={
          <>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="primary" pending={pending} disabled={!draft?.name.trim() || scheduleIssues.length > 0} onClick={save}>
              Save
            </Button>
          </>
        }
      >
        {draft && (
          <div className="stack">
            {error ? <IssueList error={error} /> : null}
            <Field label="Name">{(p) => <CommitText {...p} value={draft.name} maxLength={180} onCommit={(v) => setDraft({ ...draft, name: v.trim() })} />}</Field>
            {draft.kind === 'labor_rate' && (
              <div className="grid-2">
                <Field label="Rate per hour" hint="What the customer pays">{(p) => <MoneyInput {...p} cents={draft.data.rateCents} onCommit={(v) => setDraft({ ...draft, data: { ...draft.data, rateCents: v } })} />}</Field>
                <Field label="Cost per hour" hint="Internal, never shown to customers">{(p) => <MoneyInput {...p} cents={draft.data.costCents} onCommit={(v) => setDraft({ ...draft, data: { ...draft.data, costCents: v } })} />}</Field>
              </div>
            )}
            {draft.kind === 'payment_option' && (
              <ScheduleEditor schedule={draft.data.milestones} disabled={false} totalCents={null} onChange={(milestones) => setDraft({ ...draft, data: { milestones } })} />
            )}
            {draft.kind === 'service_plan' && (
              <>
                <div className="grid-2">
                  <Field label="Monthly price">{(p) => <MoneyInput {...p} cents={draft.data.monthlyCents} onCommit={(v) => setDraft({ ...draft, data: { ...draft.data, monthlyCents: v } })} />}</Field>
                  <Field label="Annual price" hint="Leave at $0.00 if not offered yearly">{(p) => <MoneyInput {...p} cents={draft.data.annualCents} onCommit={(v) => setDraft({ ...draft, data: { ...draft.data, annualCents: v } })} />}</Field>
                </div>
                <Field label="Included services">{(p) => <Textarea {...p} rows={3} value={draft.data.description} onChange={(e) => setDraft({ ...draft, data: { ...draft.data, description: e.target.value } })} />}</Field>
                <Field label="Coverage, response times and terms">{(p) => <Textarea {...p} rows={3} value={draft.data.terms} onChange={(e) => setDraft({ ...draft, data: { ...draft.data, terms: e.target.value } })} />}</Field>
              </>
            )}
            <Checkbox label={SECTIONS.find((s) => s.kind === draft.kind)!.defaultLabel} checked={draft.isDefault} onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })} />
            {draft.kind !== 'service_plan' && draft.isDefault && <Banner kind="info">Only one can be the default; saving this replaces the current default.</Banner>}
          </div>
        )}
      </Dialog>
    </div>
  );
}
