# Client handover and private job review

Open the job’s **Closeout** tab. The operational record stays separate from invoice delivery, collection, service coverage and technical acceptance.

## Completing the handover

1. Confirm the actual first installation day. Record the programming check and the client’s training with dates and short descriptions. Describe what the client demonstrated. Keep prices, login details and URLs out of crew notes. Crew access follows attendance for the date of work, then scheduled room visits, then the job crew. A cancelled visit alone grants no access.
2. Add each unfinished item to the punch list with an active team member and a return date. Choose **Report unusable system** for work that prevents normal use. This assigns a blocking repair even on the last scheduled day. The assigned person or manager records what was repaired and retested. A blocking item cannot be downgraded to minor to bypass the retest.
3. Review any room holds. For equipment assigned to rooms, record physical installation in Inventory staging. The old materials checkbox cannot confirm those units. A manager with Service editing access records when the customer could use the system and what they demonstrated. A schedule, paid invoice or plan decision cannot supply that proof. Record **Support contact** independently. Check the service site if it needs manual matching.
4. A minor adjustment with a return owner can stay open after handover. It stays on the punch list until someone confirms the result. A manager records the final date when all work is resolved. Another minor item reopens punch work only.
5. Correct mistaken handover proof by reopening it with the reason, recovery owner and return date. Resolve the recovery task and verify handover again. If the job moves to another customer or property, verify installation, programming, training and support again for the new site. Report a later failure through Service. A correction does not void an existing invoice or reverse a payment.

Use the team debrief for field lessons. Keep commercial findings in the owner’s review. Signed agreements determine the billing milestone. Handover records evidence and never takes a payment.

## When equipment is on hold

**Equipment on hold** keeps the recorded count visible. A product discrepancy blocks new installation confirmation for that line and keeps handover, the register, the guide and eligibility for a new handover installment open. The same rule applies to an older materials list without room assignments and to a job with minor punch work. Existing invoices, payments, plan decisions and prior receipts remain in place.

Open **Check equipment** beside the item if you have Inventory and Projects access. Otherwise ask the project manager. Compare the approved selection against the physical item in [Receiving and staging](room-fulfillment.md#check-a-model-fit-or-finish). You can correct a mistaken manual installation using **Undo**. A correction leaves the check open. Verify other equipment as usual. Once the issue is resolved, review the installed count and service register again.

## Reviewing gross profit

The company owner opens **Review job profit** explicitly. Review the original accepted version and the supporting records. No individual wage or pay rate is read. Job hours include closed project time entries less their recorded breaks. Service-call hours belong to the ticket review and are excluded. The order totals come from exactly matched received lines at placed cost. Confirm actual supplier costs, freight, direct labor, returns, checked credits and extra visits against the source records. Exclude expenses already included in another category. Purchasing returns, custody credits and service returns opened during the installation can hold the review. Enter each verified supplier credit only once, even when it appears in several queues.

- Blank amounts remain unknown. Use zero only for a verified zero. Complete missing estimate values from the signed estimate. A schedule without a readable proposal needs separate verification.
- Signed additions and signed credits adjust the tax-inclusive base. Courtesy and unsigned changes stay separate. Draft and void invoices are excluded. Settled direct receipts reduce the amount still unbilled only once. Open receivables stay on existing invoices. Pending transfers are shown separately.
- Recorded sales use issued invoice amounts and direct receipts without invoices, less their confirmed sales tax. Subtract verified direct costs net of vendor credits. Compare that profit with the original estimate before tax. The original proposal groups costs under equipment, allowances and labor. Additional costs are shown as separate effects on gross profit.
- Save a draft while evidence is incomplete. Check the listed gaps and explain differences before reconciling. Changed source figures flag an earlier review for rechecking. Earlier saves remain in a private revision history.
- Capture a specific lesson for future estimates. The latest reconciled version of each job contributes historical guidance as of its review date. Editing the review as a draft removes that lesson from suggestions. Lessons stay private and never automatically change a quote.

## Access and agent operations

Set `PROTECH_OWNER_USER_ID` to the active company owner’s administrator account UUID where there is more than one administrator. With no setting, only a single active administrator eligible to sign in can qualify. An empty, malformed or ineligible setting or ambiguous ownership disables owner-only access. Names, email addresses and token labels do not establish ownership.

- `job_handover` reads the operational record for field staff with Projects edit and CRM read access. Service information requires its own access. Pass `jobId`.
- `job_coordinate_handover` lets managers assign or update an open punch item and record a debrief. Pass `jobId`, the latest `revision`, a fresh UUID `operationId` and the `event`. Reuse the same operation and payload on retry. Read again after any conflict. Physical proof, resolution and corrections require a signed-in person.
- `money_job_profitability` returns the private comparison for one `jobId`. `money_estimating_lessons` accepts an optional `topic` and returns up to five dated lessons for the owner before estimating. Owner-only reads require Balances management and read access to Balances, CRM, Projects, Timeclock, Purchasing, Inventory, Service and Proposals, including token scopes. Only the signed-in owner can save a review.

The HTTP entry points are GET and POST on `/api/money/jobs/:id/handover` and GET and PUT on `/api/money/jobs/:id/profitability`. Owner review writes require the last `revision` and `sourceRevision`. Audit entries retain actor, action and revision without financial values. Migration `0093_job_handover.sql` adds operational records, events, punch items and private review history. It infers no historical completions and changes no existing financial records.
