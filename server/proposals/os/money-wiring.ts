// Accepted ProTech OS proposal → the job's invoicing milestones (plan 5.9 → 5.7). The money module (MNY-010)
// builds the schedule from the accepted proposal linked to the job (its payment schedule and total); this calls it
// once per acceptance. Nothing is invoiced or sent: the tracker only lists what will be due and when.
import { requireSignedCustomer } from '../../money/identity';
import { getDb } from '../../db';
import { createMilestoneSchedule } from '../../money/milestones';
import { onProposalAccepted } from './accepted';

onProposalAccepted(async (e) => {
  await requireSignedCustomer(getDb(), e.coreProjectId, e.customerId, e.proposal.quoteId);
  await createMilestoneSchedule(getDb(), e.coreProjectId, { terms: 'proposal', acceptedOn: e.acceptedAt.slice(0, 10), userId: null });
});
