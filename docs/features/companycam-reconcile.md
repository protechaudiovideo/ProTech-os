# Verify CompanyCam originals before retirement

Keep the source account and connector available. The Data Move “Check counts again” action can copy files and excludes incomplete projects. Use this separate read-only CLI instead.

1. Pause new captures on the source during the check. Obtain a current independent CompanyCam inventory for the entire account, including archived and previously skipped projects. Use one entry per project with its exact ID and count of non-deleted photos. Keep this JSON private and outside Git. Example shape only

       {"companyId":"123","projects":[{"id":"42","archived":false,"count":4},{"id":"43","archived":true,"count":7}]}

2. In an isolated trusted runner with the correct production database (read-only role), matching private Blob store and existing CompanyCam read token or configured decryption key, run the command below. Never expose credentials in arguments or logs. Budget for a complete read of both copies and associated bandwidth. No uploads or repairs occur.

       umask 077
       node_modules/.bin/tsx scripts/companycam-reconcile.ts /private/roster.json > /private/originals-report.json

3. Exit 2 means incomplete or aborted. Exit 1 means unresolved differences. Review the project and photo IDs privately. Check unexpected projects, missing or deleted originals, wrong source projects, incomplete counts, local-only IDs and byte differences. Resolve separately and rerun. No automatic deletion or disconnection.
4. Exit 0 verifies original bytes for the supplied inventory at that time. Confirm the independent roster includes all archives, verify a backup can be restored, check client/job assignments and review any separate videos, annotations, tags, comments or documents before retirement. This check covers photo originals only. A successful run cannot detect an omitted archived project invisible to both the supplied inventory and the token.

## After disconnection

Use [private archive verification](../mcp.md#verify-the-private-companycam-archive) for a scoped production check. Keep the historical receipt as the previous cutoff. Verify the exact ID set against fresh global and per-project inventories. Compare the source SHA-256 and size against actual private file reads, including distinct annotated renditions. Retain previously deleted rows separately. An inventory result alone cannot prove that storage is readable.

Check post-cutoff files against both imported and native images, including trash. Confirm each destination independently. A shared project folder can span jobs. The owner transfer tool accepts only a reviewed batch, checks the original bytes before saving and verifies the stored original. Recheck private storage and the source inventory after the final write. Preserve accessible videos, project files, Pages, reports, checklists, comments and tags separately with their project IDs. Record any unavailable source files before making a retirement decision.
