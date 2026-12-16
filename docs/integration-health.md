# Integration Health

Open Settings → Integrations → Integration Health as a signed-in admin. Provider checks read configuration, validate saved grants locally where possible and summarize recorded activity. Activity can predate a database copy. It does not guarantee provider availability. No check refreshes an OAuth grant or starts a worker.

Review shows cross-app counts, including pending and held work. Missing counts mean unavailable. A zero count cannot rule out new work created by a run. Compare file list reads only object metadata from this environment and compares the keys used at launch. A missing reference needs investigation before repair. The comparison does not download, move, delete or restore anything.

## Activating a schedule

1. Identify the owner, first eligible record and cutoff. Reconcile earlier work and stop overlapping senders. Test cancellation, failures and retries with fixtures. Hold a job until its own processing and backfill rules are verified.
2. Use Check schedule to read eligibility without executing. The schedule uses UTC. Timestamps display in the browser’s timezone. Preview has no automatic cron invocations. A worker finishing successfully can still report held work in its own app.
3. Production requires CRON_SECRET and PRODUCTION_JOBS_ENABLED=true. Every job also requires an explicit approval scoped by deployment environment in core.integration_settings. Confirm all switches are off before lifting the master hold. A schedule approval never starts a job by itself.
4. Enable just one schedule. Review its first cycle before enabling another. Pause stops future claims. Existing leases finish. The audit log records admin changes. Do not roll back to a build without these controls while any master switch is on.

## Delivery pilots

The delivery tab adds a per-channel gate to Sign, portal, project and billing email, SMS, Slack, push and the shared Grokbot webhook. Existing opt-outs, app-specific switches and permissions still apply. Keep OUTBOUND_ENABLED off through the foundation release. Before enabling it, independently review other external operations, including calendar writes, accounting and payment settings. This dashboard does not replace those controls.

On Vercel, allow only reviewed exact destinations using comma-separated environment values named DELIVERY_&lt;CHANNEL&gt;_PILOT. Use SIGN, PORTAL, PROJECT or BILLING for an email address, SMS for a phone number, SLACK for the destination channel, PUSH for the internal user ID or BOT for the exact configured endpoint. No wildcards. The pilot values are private. The bot endpoint can serve multiple workflows, so verify all producers before opening it. Push requires its own approval independently of general sending. In-app notifications and invitations retain their existing paths.

Never copy credentials or business data between environments on routine promotions. Keep historical transfers, data cleanup, payroll and payments paused during the initial rollout.
