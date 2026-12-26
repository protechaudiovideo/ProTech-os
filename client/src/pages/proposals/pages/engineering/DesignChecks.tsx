import { DisclosureSummary } from '@/components/ui/disclosure';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ClipboardList, ExternalLink } from 'lucide-react';
import type { DesignFee, DesignReview, Drawing } from '@shared/engineering-design';
import { formatCents } from '@shared/proposals/money';
import { publicationsKey } from '../../components/proposal/api';
import { ButtonLink, Badge, Banner, Button, Dialog, Field, Input, useToast } from '../../components/ui';
import { osFetch } from '../../lib/osApi';
import { errorMessage } from '../../lib/api';
import { LayoutPreview } from './LayoutPreview';

function Fee({ fee }: { fee: DesignFee }) {
  const [area, setArea] = useState(String(fee.area ?? ''));
  const feet = Number(area);
  const valid = Number.isSafeInteger(feet) && feet > 0 && feet < 1_000_000;
  const label = fee.scope === 'Whole home' ? 'Home area' : 'Affected area';
  return (
    <li>
      <strong>{fee.scope}</strong>
      {fee.centsPerSqFt && (
        <>
          <Field label={label + ' in square feet'} hint="Confirm the area before using this estimate.">
            {(props) => (
              <Input
                {...props}
                type="number"
                min="1"
                max="999999"
                step="1"
                inputMode="numeric"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              />
            )}
          </Field>
          <p>
            {formatCents(fee.centsPerSqFt)} per ft²{' '}
            {valid && (
              <>
                · <strong>{formatCents(feet * fee.centsPerSqFt)}</strong> reference only
              </>
            )}
          </p>
        </>
      )}
      {fee.specialty && (
        <p>Quote drawings, coordination and revisions by expected effort. No specialty minimum is set.</p>
      )}
    </li>
  );
}

function Links({ drawings, quoteId }: { drawings: Drawing[] | null; quoteId: string }) {
  const [planId, preview] = useState<string>();
  const active = drawings?.find((d) => d.plan && d.plan.id === planId);
  return (
    <>
      {drawings?.map((item) => (
        <li key={item.url}>
          <ButtonLink variant="ghost"><a href={item.url} target="_blank" rel="noopener noreferrer">
            {item.label}
            <ExternalLink size={15} aria-label="Opens in a new tab" />
          </a></ButtonLink>
          {item.plan && (
            <Button size="s" onClick={() => preview(item.plan?.id)}>
              Preview locations
            </Button>
          )}
          <p className="muted">{item.summary}</p>
          {item.questions.map((q) => (
            <p key={q}>{q}</p>
          ))}
        </li>
      ))}
      {active && <LayoutPreview drawing={active} quoteId={quoteId} close={() => preview(undefined)} />}
    </>
  );
}

export function DesignChecks({ design, disabled }: { design: DesignReview; disabled: boolean }) {
  const { quoteId, quoteRevision, systems, hold, layouts, racks, fees, sizing } = design;
  const client = useQueryClient();
  const toast = useToast();
  const [route, setRoute] = useState<{ id: string; label: string; revision: number }>();
  const create = useMutation({
    mutationFn: ({ id, revision }: { id: string; revision: number }) =>
      osFetch('/engineering/quotes/' + encodeURIComponent(quoteId) + '/measurement', {
        body: { lineId: id, quoteRevision: revision },
      }),
    onSuccess: async () => {
      setRoute(undefined);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['engineering', 'bench'] }),
        client.invalidateQueries({ queryKey: ['engineering', 'quote', quoteId] }),
        client.invalidateQueries({ queryKey: publicationsKey(quoteId) }),
      ]);
      toast.show({
        kind: 'success',
        message: 'Measurement assigned. Open Equipment tests to reassign or record evidence.',
      });
    },
  });
  const hasRack = sizing.some((s) => s.name === 'Rack Builder');
  return (
    <section className="card eng-before" aria-labelledby="design-before">
      <header className="row">
        <h2 className="eng-heading" id="design-before">
          <ClipboardList size={17} aria-hidden />
          {design.stage === 'accepted'
            ? 'Accepted design'
            : design.stage === 'history'
              ? 'Design history'
              : 'Before you present'}
        </h2>
        {hold && (
          <Badge tone="danger">{design.stage === 'proposal' ? 'Presentation on hold' : 'Review equipment'}</Badge>
        )}
      </header>
      {design.acceptedChange && (
        <p className="small muted">
          Includes approved changes through revision {design.acceptedChange}. The original proposal stays intact.
        </p>
      )}
      {hold && (
        <p className="small">
          {design.holdDetails[0] ||
            (hold === 'test'
              ? 'Resolve critical tests in Equipment tests. Check the design first if no tests are listed.'
              : hold === 'missing'
                ? 'Refresh the proposal to check the saved equipment.'
                : 'Resolve the incompatible equipment in Engineering. Check earlier versions if the same design was copied.')}
        </p>
      )}
      {design.review === 'unreviewed' && (
        <p className="small muted">No review requested yet. These local checks cannot confirm the design.</p>
      )}
      {design.review === 'incomplete' && (
        <p className="small muted">No findings returned. The design still needs review.</p>
      )}
      <div className="eng-checks">
        <details className="eng-source">
          <DisclosureSummary density="row">
            Rooms and parts · {systems.length} {systems.length === 1 ? 'system' : 'systems'} · {design.hours} h
          </DisclosureSummary>
          <p className="small muted">
            Check bundled, existing and client-supplied parts before adding anything. Include fitting labor once.
          </p>
          {!systems.length && <p>Add equipment or describe which existing systems the work covers.</p>}
          <ul className="eng-list small">
            {systems.map((s) => (
              <li key={JSON.stringify(s.lineIds)}>
                <strong>
                  {s.room} · {s.system}
                </strong>
                <p className="muted">
                  {s.lineIds.length} equipment {s.lineIds.length === 1 ? 'line' : 'lines'} · {s.hours} h
                </p>
                <p>
                  {s.intent ? (
                    <>
                      {s.intent} <span className="muted">· {s.intentSource}</span>
                    </>
                  ) : design.editable ? (
                    'Add the intended outcome for this room and system to the scope.'
                  ) : (
                    'Confirm the intended outcome against the recorded scope.'
                  )}
                </p>
                {s.missing.length > 0 && <p>Check {s.missing.join(', ')}.</p>}
                {s.routes.map((r) => (
                  <div key={r.lineId} className="row-between">
                    <span>
                      {r.name} ·{' '}
                      {r.task
                        ? (r.task.status === 'measured' ? 'Measured' : 'Measurement due') +
                          ' · ' +
                          (r.task.assignedTo ?? 'Unassigned') +
                          (r.task.status === 'measured' ? '' : r.task.critical ? ' · Before presentation' : ' · Before wire purchase')
                        : 'Confirm cable route'}
                    </span>
                    {!r.task && design.editable && (
                      <Button
                        size="s"
                        disabled={disabled}
                        onClick={() => {
                          create.reset();
                          setRoute({ id: r.lineId, label: s.room + ' · ' + r.name, revision: quoteRevision });
                        }}
                      >
                        Assign measurement
                      </Button>
                    )}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </details>
        <details className="eng-source">
          <DisclosureSummary density="row">Drawings and sizing{design.plansExpected && layouts?.length === 0 ? ' · Plans needed' : ''}</DisclosureSummary>
          <ul className="eng-list small">
            <li>
              <strong>Floor plans</strong>
              <p>
                {layouts === null
                  ? 'Ask a designer with job and floor plan access to review the locations.'
                  : 'Mock up all locations on available plans. Confirm scale and measure actual cable routes.'}
              </p>
              {design.layoutUrl && (
                <ButtonLink variant="ghost"><a href={design.layoutUrl}>
                  Open floor plans
                </a></ButtonLink>
              )}
              {hasRack && design.rackUrl && (
                <ButtonLink variant="ghost"><a href={design.rackUrl}>
                  Open Rack Builder
                </a></ButtonLink>
              )}
              {!design.layoutUrl && layouts !== null && design.editable && (
                <ButtonLink variant="ghost"><Link to={'/quotes/' + quoteId + '?tab=protech'}>
                  Check the job link in Pricing &amp; client
                </Link></ButtonLink>
              )}
            </li>
            <Links drawings={layouts} quoteId={quoteId} />
            <Links drawings={racks} quoteId={quoteId} />
            {sizing.map((item) => (
              <li key={item.name}>
                <strong>{item.name}</strong>
                <p>{item.summary}</p>
                {item.questions.map((q) => (
                  <p key={q}>{q}</p>
                ))}
              </li>
            ))}
          </ul>
        </details>
        {fees.length > 0 && (
          <details className="eng-source">
            <DisclosureSummary density="row">Design services · {fees.map((f) => f.scope).join(', ')}</DisclosureSummary>
            <p className="small muted">
              Private estimates only. Quote design separately from any Wi-Fi assessment. No fee is added.
            </p>
            <ul className="eng-list small">
              {fees.map((f) => (
                <Fee fee={f} key={f.scope + '-' + f.area} />
              ))}
            </ul>
          </details>
        )}
      </div>
      {route && (
        <Dialog
          open
          title="Assign a cable measurement?"
          onOpenChange={(open) => {
            if (!open && !create.isPending) setRoute(undefined);
          }}
          footer={
            <>
              <Button variant="ghost" disabled={create.isPending} onClick={() => setRoute(undefined)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                pending={create.isPending}
                disabled={disabled || route.revision !== quoteRevision}
                onClick={() => create.mutate(route)}
              >
                Assign to me
              </Button>
            </>
          }
        >
          <div className="stack">
            <strong>{route.label}</strong>
            <p>
              This holds presentation until you record the measured route, length and wire type. Reassign it in
              Equipment tests if a technician needs to visit.
            </p>
            {route.revision !== quoteRevision && (
              <Banner kind="warn">The proposal changed. Close this window and check the saved equipment.</Banner>
            )}
            {create.isError && <Banner kind="danger">{errorMessage(create.error)}</Banner>}
          </div>
        </Dialog>
      )}
    </section>
  );
}
