# Data move: writing a copier

How each Replit app's production data is copied into ProTech OS (plan §8, `docs/phase-6-plan.md`). The framework is in
`server/datamove/`; KGEAR (`copiers/kgear.ts`) and Origin (`copiers/origin.ts`) are the pattern to follow.

## Rules

- **Sources are only read.** `openSource()` opens the connection with `default_transaction_read_only=on` and runs every
  read in `BEGIN … READ ONLY` after checking Postgres agrees. Never open a source any other way.
- **Nothing in ProTech OS is deleted.** Rows keep their source key (`id`) and are upserted on it, so a rerun updates.
  A target row the copy did not write (made in ProTech OS) is never overwritten: that source row is reported as a
  conflict. Only steps whose target ProTech OS seeds from the same app data (Origin's catalog) set `replaceSeeded`.
- **Production is refused** unless `ALLOW_PRODUCTION_DATAMOVE=true` (set by Ben after the rehearsal sign-off).
- No real addresses, people or secrets in code, fixtures or docs. Tests use local scratch databases only.

## The interface (`server/datamove/types.ts`)

```ts
const copier: Copier = {
  key: 'kgear', label: 'KGEAR Calculator', envVar: 'SRC_KGEAR_DATABASE_URL',
  ignoredTables: { users: 'Logins: ProTech OS login replaces them…' },   // anything else unknown is a warning
  steps: [{
    key: 'projects', label: 'Saved projects',
    source: { table: 'projects', key: 'id', columns: ['id', 'user_id', 'name', …], ignore?: { col: 'why' }, where?: { sql, label } },
    target: kgearProjects,                 // the Drizzle table; targetKey defaults to 'id'
    money?: [{ label, source: 'price', target: 'price', scale?: 100 }],
    sample?: 5, batchSize?: 500, replaceSeeded?: false,
    async prepare(ctx) { ctx.state.users = await loadSourceUsers(ctx.source, {...}); },   // once per tick
    transform(row, ctx) { … return { id: row.id, user_id, … } or skip('owner has no ProTech OS user'); },
  }],
};
```

- `source.columns` are the columns the copy reads; a missing one **fails** the step with a clear message, a source
  column that is neither listed nor in `ignore` is a **warning** ("not copied"). `where` is a planned exclusion (e.g.
  Auto SMS demo events) and is shown in the count check.
- `transform` returns target column names (snake_case, as in the database). Timestamps, dates and numerics arrive as
  the database's text and are written as text, so nothing shifts through a JavaScript Date. Values are converted to
  the target column types by Postgres (`jsonb_populate_recordset`). Returning a column the target lacks, or no key,
  fails the step as a copier bug.
- Register the copier in `server/datamove/registry.ts`. Steps run in order (parents before children).
- `source.key` is the primary key (or another unique, never-null column). A table with no id column, whose rows
  are identified only by a unique pair, uses a **composite key**: `key: ['package_id', 'project_item_id']`
  (Projects' `package_item_links`). Batches are then keyset-paginated on the tuple (`(a, b) > ($1, $2)`), the
  cursor, `copied_rows` and skipped keys hold the pair as a JSON array of text (`["pkg-1","item-9"]`), rows are
  upserted `on conflict (a, b)`, and the count, extra, conflict and sample checks look rows up by the pair.
  `targetKey` defaults to the same columns; the target needs a unique index on exactly those columns, and the
  key columns must never be null. Single-column keys work exactly as before.

## Helpers

| Helper | Where | Use |
| --- | --- | --- |
| `openSource(url)` | `source.ts` | Read-only source: `query`, `read` (one READ ONLY transaction), `columns`, `tables` |
| `loadSourceUsers(source, { table, id, email, name })` | `matching.ts` | The app's users table: id → email and name (fails clearly on missing columns) |
| `ctx.person(email, { name, what, ref })` | step context | ProTech OS user id by lowercased email, or null; a miss is listed under "People not matched" |
| `ctx.customer({ email, phone, name, address1 }, { key, label, what, ref })` | step context | Customer id via `server/crm/matching.ts` (email, phone, name + address), or null; listed with the reason and candidates |
| `skip(reason)`, `pick(row, cols)` | `types.ts` | Leave a row out (counted per reason); copy columns unchanged |
| `keyCols(key)`, `keyText(row, cols)` | `keys.ts` | A step's key column(s); a row's key in the text form the bookkeeping uses (e.g. for a `ref`) |

## What the runner does (`runner.ts`)

- **Start** (Admin → Data move, or `scripts/datamove.ts`) queues a run with one row per step. The `datamove-worker` job
  (every minute) takes the lease, continues the oldest active run and stops itself after ~240 s; the next tick resumes
  from each step's cursor. Each batch's rows, its bookkeeping and the cursor commit in one transaction.
- Per step: columns check at the start; keyset batches on `source.key` (one column or a tuple); then the checks: **count** (source total,
  planned exclusions, skipped by reason, how many ProTech OS has), **extra** (target rows not from the source),
  **money** (sums of the copied rows, plus money in rows not copied), **conflicts** (ids or unique values already used
  in ProTech OS: always a failure), **sample** (N random copied rows read again, transformed again, and compared field
  by field). Run-wide: **tables** (source tables nothing copies or ignores) and **unmatched**.
- The id sequence of each target table is moved past the copied ids, so new ProTech OS rows never collide.
- A run that fails (missing column, source unreachable) shows the error; fix it and press **Resume**.

## Fixture recipe (per app)

1. Make a UTF8 scratch database: `create database dm_src_<app> encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0`.
2. Create the app's **real** schema with the app's own code from its Replit snapshot (installed copies are in the build
   scratchpad): run its start-up SQL (`initDb` for KGEAR), or its `drizzle-kit push` for Drizzle apps, plus any tables
   libraries create (connect-pg-simple's `session` table from `node_modules/connect-pg-simple/table.sql`). For apps
   with hand-written SQL migrations (Sign), apply those.
3. `pg_dump --schema-only --no-owner dm_src_<app> > tests/server/datamove/fixtures/<app>-schema.sql`. Remove pg_dump's
   `\restrict` / `\unrestrict` lines (psql-only; the test loader also skips lines starting with `\`) and add a header
   comment saying how it was made.
4. Seed rows: the app's own seed (if it has one) plus **fictional** rows (example.com-style emails, placeholder
   hashes) that cover: a person who matches a ProTech OS user (mixed-case email), one who doesn't, one without an
   email, money columns, JSON columns, timestamps, and any planned exclusion. Either hand-written SQL
   (`kgear-seed.sql`) or `pg_dump --data-only --inserts --column-inserts` of the seeded database (`origin-seed.sql`).
5. Tests (`tests/server/datamove/`): `createSourceDb('<app>', [schema, seed])`, then run the copier with `startRun` +
   `tick` and assert rows, links to people/customers, checks, an idempotent rerun, and (once, in the framework tests)
   the read-only source and the unknown-column warning.

Try it locally:
`DATABASE_URL=postgres://postgres@127.0.0.1:54329/<local db> npx tsx scripts/datamove.ts --app <key> --source postgres://postgres@127.0.0.1:54329/dm_src_<app>`
(both databases must be local).

## Checklist for a new copier

- [ ] Read the app's feature file, "ProTech OS status": every table/column rename, dropped column (e.g. Auto SMS
      `clicksend_*`), planned exclusion (SMS-067 demo events), and data rule (ProTrack duplicate tracking numbers).
- [ ] Every source table is either a step or in `ignoredTables` with the reason.
- [ ] Every source column is in `columns` or `ignore` (password hashes, tokens, Replit-only fields).
- [ ] A table without an id column is copied on its unique columns (`key: ['a', 'b']`), not left out.
- [ ] People are mapped by email with `ctx.person`; customers with `ctx.customer`; nothing is guessed.
- [ ] Parents before children; foreign keys to unmatched parents are skipped with a reason, not left dangling.
- [ ] Money columns are listed in `money` (with `scale` if units change).
- [ ] Rows that ProTech OS seeds from the same data: `replaceSeeded: true`, and say so in a comment.
- [ ] Files (photos, PDFs, uploads) are not part of these steps: they come from the export bundle (Phase 6 plan).
- [ ] Fixture (real schema + fictional seed) committed; tests cover rows, links, checks, rerun.
- [ ] Anything in the snapshot code that may not match production is listed in the report.
