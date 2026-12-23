import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import { BottomSheet, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { get, post } from '@/lib/api';
import { procedureTitles, topics, type Procedure, type ProcedurePreview, type ProcedureTopic } from '@shared/handbook';
import { errorText, Group, Loading, Row, useOnbAccess, when } from './common';

export type TrainingReview = {
  reviewedAt: string | null;
  ownerApprovedAt: string | null;
  ownerApproved: boolean;
  legacyUnverified: boolean;
};

export function trainingLabel(v: TrainingReview) {
  if (v.ownerApproved) return 'Owner approved';
  if (v.legacyUnverified) return 'Earlier approval unverified';
  return v.reviewedAt ? 'Reviewed · Awaiting owner approval' : 'Proposed';
}

export function HandbookButton({ manage = false }: { manage?: boolean }) {
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState<ProcedureTopic | null>(null);
  return (
    <>
      <Button variant="outline" className="min-h-11" onClick={() => { setTopic(null); setOpen(true); }} data-testid="open-handbook">
        <BookOpen /> Handbook
      </Button>
      {open && <BottomSheet open onOpenChange={setOpen} title={topic ? procedureTitles[topic] : 'Team handbook'}
        description={topic ? 'Current procedure from Notion' : 'Choose a job to check the latest approved instructions.'}
        testId="sheet-handbook" footer={<>
          {topic && <Button variant="outline" onClick={() => setTopic(null)}>All procedures</Button>}
          <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
        </>}>
        {topic ? <HandbookProcedure topic={topic} manage={manage} /> :
          <Group>{topics.map(t => <Row key={t} title={procedureTitles[t]} onClick={() => setTopic(t)} testId={'procedure-' + t} />)}</Group>}
      </BottomSheet>}
    </>
  );
}

const labels = { approved: 'Owner approved', missing: 'Unavailable', unapproved: 'Needs approval', stale: 'Check again' };
type Decision = { action: 'approve'; revision: string; decisionId: string | null } | { action: 'withdraw'; decisionId: string };

function HandbookProcedure({ topic, manage }: { topic: ProcedureTopic; manage: boolean }) {
  const { userId } = useOnbAccess();
  const url = '/api/onboarding/procedures/' + topic;
  // Never retain a preview in another session, or show an earlier answer during a failed refresh.
  const query = useQuery<ProcedurePreview>({
    queryKey: [url, userId, manage], gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: true,
    queryFn: async () => manage ? get<ProcedurePreview>(url + '/preview') : { procedure: await get<Procedure>(url) },
  });
  const [confirm, setConfirm] = useState<Decision | null>(null);
  const decide = useMutation({
    mutationFn: (values: Decision) => post(url + '/decision', values),
    onSettled: async () => { setConfirm(null); await query.refetch(); },
  });
  const refresh = () => { setConfirm(null); decide.reset(); void query.refetch(); };
  if (query.isFetching || query.isPending) return <Loading />;
  if (query.isError || !query.data) return (
    <div role="alert"><p>We couldn’t check the handbook. Ask the owner before proceeding.</p>
      <Button variant="outline" className="mt-2 min-h-11" onClick={refresh}>Try again</Button></div>
  );
  const { procedure: p, review } = query.data;
  const candidate = review?.candidate;
  const steps = p.status === 'approved' ? p.steps : candidate?.steps;
  const valid = confirm && confirm.decisionId === review?.decisionId &&
    (confirm.action === 'approve' ? confirm.revision === candidate?.revision : review?.canWithdraw);
  return (
    <div className="min-w-0 space-y-3 text-body">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={p.status === 'approved' ? 'ok' : 'warn'}>{labels[p.status]}</StatusBadge>
        <span className="text-small text-ink-muted">Checked {when(p.checkedAt)}</span>
      </div>
      {p.status === 'approved'
        ? <p className="text-small text-ink-muted">Approved {when(p.approvedAt)}</p>
        : <p role="status" data-testid="procedure-stop">{p.reason} {review ? 'Check the source before using it.' : 'Ask the owner before proceeding.'}</p>}
      {candidate && <h3 className="text-small font-semibold">Owner preview · Updated {when(candidate.editedAt)}</h3>}
      {steps && <div className="max-h-[38dvh] space-y-3 overflow-y-auto break-words rounded-xl bg-surface-sunk p-3" tabIndex={0}>
        {steps.map((s, i) => <p key={i} className="whitespace-pre-wrap">{s}</p>)}
      </div>}
      {decide.error && <p role="alert" className="text-small text-destructive">{errorText(decide.error)}</p>}
      {valid && confirm ? <>
        <p className="text-small">{confirm.action === 'approve'
          ? 'Staff and assistants can read this exact wording until the source changes or you withdraw approval.'
          : 'Staff and assistants will lose access through ProTech OS. The original page stays in Notion.'}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => setConfirm(null)} disabled={decide.isPending}>Cancel</Button>
          <Button className="min-h-11" onClick={() => decide.mutate(confirm)} disabled={decide.isPending}>
            {confirm.action === 'approve' ? 'Confirm approval' : 'Confirm withdrawal'}
          </Button>
        </div>
      </> : <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-11" onClick={refresh}>Check again</Button>
        {review?.canWithdraw && review.decisionId && <Button variant="outline" className="min-h-11"
          onClick={() => setConfirm({ action: 'withdraw', decisionId: review.decisionId! })}>Withdraw approval</Button>}
        {review && candidate && <Button className="min-h-11"
          onClick={() => setConfirm({ action: 'approve', revision: candidate.revision, decisionId: review.decisionId })}>Approve procedure</Button>}
      </div>}
    </div>
  );
}
