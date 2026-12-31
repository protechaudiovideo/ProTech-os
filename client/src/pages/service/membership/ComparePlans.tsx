import { useState } from 'react';
import { Check, Minus, Mail } from 'lucide-react';
import { Table } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { membershipComparison, upgradeTiers, type UpgradeTier } from '@shared/membership-comparison';
import type { MembershipPlan } from '@shared/service-membership';
import { dollars, type Enrollment } from './Review';
import './compare-plans.css';

type Column = ReturnType<typeof membershipComparison>[number];
const rows: [string, (c: Column) => boolean | string, string?][] = [
  ['24/7 remote support', () => true],
  ['First response', (c) => c.firstResponseMinutes + ' min', 'response'],
  [
    'Urgent on-site appointment',
    (c) => (c.urgentAppointmentDays === 1 ? 'Next day' : 'Within ' + c.urgentAppointmentDays + ' days'),
    'visit',
  ],
  ['System health monitoring', (c) => c.monitoring],
  ['Urgent follow-up · 9 a.m. to 8 p.m.', (c) => (c.urgentCoordinationHours === 1 ? '1 hour' : '2 hours')],
  ['Overnight escalation', (c) => 'By ' + c.overnightBy],
  ['Priority scheduling', () => true],
  ['Preferred labor rates', () => true],
  ['Standard trip fee waived', () => true],
];

export function ComparePlans({ plan, focus, live }: { plan: MembershipPlan; focus: string; live?: Enrollment }) {
  const [selected, setSelected] = useState<UpgradeTier | null>(null);
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const columns = membershipComparison(plan);
  const choice = columns.find((c) => c.tier === selected);
  const period = plan.cadence === 'annual' ? 'year' : 'month';
  const busy = status === 'sending';
  async function request() {
    if (!selected || busy) return;
    setStatus('sending');
    try {
      if (live && (await live.requestUpgrade(selected)).status !== 'sent') throw Error();
      setStatus('sent');
    } catch {
      setStatus('error');
    }
  }
  return (
    <section className="support-comparison" aria-label="Compare support plans">
      <h2>Compare support plans</h2>
      <p>
        Pricing per {period} for {plan.property}. Priority is the plan in your proposal.
      </p>
      <Table layout="embedded" density="inherit" className="mt-5 mb-3 table-fixed text-center">
        <thead>
          <tr>
            <th scope="col">Membership</th>
            {columns.map((c) => (
              <th key={c.tier} scope="col">
                {c.name}
                <span>{dollars(c.amount)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value, key]) => (
            <tr key={label} className={focus === key ? 'compare-highlight' : undefined}>
              <th scope="row">{label}</th>
              {columns.map((c) => {
                const v = value(c);
                return (
                  <td key={c.tier}>
                    {typeof v === 'string' ? (
                      v
                    ) : v ? (
                      <>
                        <Check aria-hidden="true" />
                        <span className="sr-only">Included</span>
                      </>
                    ) : (
                      <>
                        <Minus aria-hidden="true" />
                        <span className="sr-only">Not included</span>
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </Table>
      <p className="plan-notes">
        Urgent follow-up starts when we escalate an issue. Times are Eastern. Monitoring requires compatible equipment
        and covers alerts from 6 a.m. to 10 p.m. Advanced Support is billed hourly. Travel charges may apply.
      </p>
      <div className="plan-interest">
        <div>
          <h3>Interested in a different plan?</h3>
          <p>Ask Ben for a new proposal. Your current offer stays the same.</p>
        </div>
        {upgradeTiers.map((tier, i) => (
          <Button
            type="button"
            key={tier}
            variant="secondary"
            onClick={() => {
              setSelected(tier);
              setStatus('idle');
            }}
          >
            Request {columns[i + 1].name}
          </Button>
        ))}
      </div>
      <Dialog
        open={!!choice}
        onOpenChange={(open) => {
          if (!open && !busy) setSelected(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {status === 'sent'
                ? live
                  ? 'Request sent'
                  : 'Preview complete'
                : 'Request a ' + choice?.name + ' proposal?'}
            </DialogTitle>
            <DialogDescription>
              {!live && <strong>Preview only. No email will be sent. </strong>}
              {status === 'sent'
                ? live
                  ? 'We emailed Ben your request for a ' + choice?.name + ' proposal.'
                  : 'The client would see a confirmation here.'
                : 'Ask Ben to prepare a ' + choice?.name + ' proposal for ' + plan.property + '. '}{' '}
              This won’t change your Priority offer or charge you.
            </DialogDescription>
          </DialogHeader>
          {status === 'error' && (
            <p role="alert">
              We couldn’t confirm delivery.{' '}
              <a
                className="underline"
                href={
                  'mailto:ben@protechaudiovideo.com?subject=' +
                  encodeURIComponent('Request for a ' + choice?.name + ' proposal')
                }
              >
                Email Ben directly
              </a>{' '}
              to follow up.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setSelected(null)}>
              {status === 'sent' ? 'Done' : 'Cancel'}
            </Button>
            {status === 'idle' || busy ? (
              <Button type="button" disabled={busy} onClick={request}>
                <Mail />
                {busy ? 'Sending…' : live ? 'Send request' : 'Preview request'}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
