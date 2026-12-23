# Signed change invoice coverage

The operations owner can review two counts of jobs, including completed jobs. Each count covers current records regardless of the month selected for historical activity.

- **Incomplete invoice coverage** counts a job once if at least one positive, signed and accepted change has no matching ProTech OS invoice or its issued invoices total less than its accepted amount. A scheduled partial invoice may be intentional. Check the signed terms and outside invoices before taking action.
- **Records to verify** counts a job once if a change has incomplete or inconsistent signature evidence, a disputed customer or site link, a conflicting invoice reference or an invoice total above the accepted amount. Resolve the discrepancy before relying on that change. A different verified change on the same job can independently qualify for the first count.

A fully invoiced change stays covered regardless of payment status. Voids and drafts contribute nothing. The calculation excludes unsigned offers, declined and courtesy work, zero amounts and credits. An acceptance without a signature or a signature without acceptance requires review. Earlier records without a saved site can qualify when the job, customer and any linked property agree.

The read-only `signedChangeCoverage` helper in `server/money/signed-change-coverage.ts` returns only `incompleteJobs` and `uncertainJobs` from one database snapshot after owner and operations permission checks. It reads no payment or collection records. It never issues an invoice, changes signed terms or contacts a customer.
