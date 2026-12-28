# Invite-only launch

- Preview tracks `claude/phase-5` at `protech-os-demo.vercel.app` behind Vercel Standard Protection. Live uses `os.protechaudiovideo.com`. Test and verify Preview before releasing that tested revision to Production. Never promote a build with Preview credentials.
- Vercel builds run SQL migrations only. Do not run the historical rehearsal script to release. Preview requires REHEARSAL_DATABASE_URL. Production requires a dedicated LIVE_DATABASE_URL and LIVE_BLOB_READ_WRITE_TOKEN. Keep those secrets out of Preview. Keep the original integrated DATABASE_URL separate. Scope APP_URL and Google redirect URIs per environment.
- For the first release, pause editing and snapshot the populated demo with data, schema and Drizzle history into a new non-expiring database. Keep a recoverable source. Verify counts, admin access, encrypted fields and private file objects in an independent store. Invalidate copied sessions, pending links, OAuth states and API credentials in the new database before launch. Review external integrations and existing legacy users. Never sync business data on subsequent code releases.
- Keep automatic outbound traffic, data moves and scheduled work off until reviewed. Production cron requires PRODUCTION_JOBS_ENABLED=true. Later live SQL changes require ALLOW_PRODUCTION_MIGRATIONS=true.
- For email delivery, configure RESEND_API_KEY, INVITE_FROM_EMAIL on a verified domain, HTTPS APP_URL and INVITE_EMAIL_ENABLED=true. This does not enable other outbound queues. Without delivery, share the one-use link privately. Reissue invalidates the prior invitation. Revoke cancels a pending invitation. Deactivate accepted accounts to stop access.
- Verify an anonymous visit reaches ProTech sign-in and private APIs require login. Test Google and password-only accounts with permission, including wrong-account denial, expiration, revocation and role access. Never send test invitations to staff without approval.
- Roll back only to an invite-aware build. If none exists, hold traffic. Older versions lack the pending-account checks. Keep the two databases isolated during recovery.

## Initial snapshot only

Set COPY_LIVE_FILES=true in Production for the initial build. It checks the target compute, retires copied credentials once, copies only referenced private files and records successful verification. A failed copy can resume with the same flag. Review counts and investigate missing source files. Disable the flag and remove Production access to the demo file store before launch. Confirm the live Google callback, then set LIVE_ACCESS_ENABLED=true and redeploy to open access. Keep COPY_LIVE_FILES disabled thereafter.

## Automatic releases

Ben approved ongoing demo-first production releases on December 17, 2026, including SQL migrations. Keep `ALLOW_PRODUCTION_MIGRATIONS=true` scoped to Production. This permission does not authorize data transfers. Keep `COPY_LIVE_FILES` and `ALLOW_PRODUCTION_DATAMOVE` off. Never run the historical import script during release.

1. Run relevant tests and push a scoped change to `claude/phase-5`. Prefix a hold with `[demo-only]`. Do not include a held change in the same push as a release. If a failed demo was fully reverted, a later retry can skip the reverted commits only when the last held commit restores the exact original Git tree. Any remaining held change still blocks release.
2. The GitHub release workflow tests the release script, builds the candidate against current main, checks TypeScript and server startup, and requires a successful ProTech Vercel status for the demo commit. The separate, longer CI suite continues to run independently. Inspect the affected feature on demo and report any failing checks.
3. The workflow recomputes the candidate and verifies both branch heads. It pushes a single child of main titled `Release verified demo <full demo SHA>`. Vercel builds that revision with Production settings. Confirm the matching deployment on the live hostname, check `/api/health` and verify the feature. Monitor build logs for migration results.
4. If builds fail, changes overlap, or another release advances main, inspect the failure and reconcile only the intended changes. Repeat checks before retrying. Never force-push or merge old branch differences. A push limited to the release workflow or its own helper scripts requires the releasing agent to publish the verified delta directly. GitHub's default workflow token cannot publish workflow changes.

### One shared server test

An older demo can contain a different test of an unreleased feature below the test being fixed. By default an overlap stops the release. After separately reviewing both files, a release can pin one identical change in a regular `tests/server/<name>.test.ts` file. Assemble the expected production test from the current production copy and just the intended edits. Verify that all unrelated lines remain byte-for-byte the same on each branch. Run both variants. Put a blank line after the final commit subject, then include this single trailer.

```text
Reviewed-test-delta: tests/server/<name>.test.ts <previous-demo-blob> <tested-demo-blob> <current-production-blob> <reviewed-result-blob>
```

Use the four full Git file IDs. Get each ID from the corresponding tree with `git rev-parse REVISION:path` or from a separately inspected file with `git hash-object path`. This line records the exact files, without granting approval. The release still applies the normal patch to production and checks both the expected output and the full changed lines, context and offsets. A stale ID, shifted lines, a second overlapping file, an unused entry or a mode change stops the release. The exception cannot cover application code or migrations. Run `bash scripts/test-release-tree.sh` before using this path. All normal release checks still apply.
