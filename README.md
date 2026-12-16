# ProTech OS

One CRM for ProTech Audio & Video, built around the customer. See `PROTECH_OS_PLAN.md` for the plan, `docs/architecture.md` for how it is built, and `docs/features/` for the feature lists every module must pass.

## Demo updates

[Open the ProTech OS demo](https://protech-os-demo.vercel.app). This is the shared demo address for every release. Older phase links in the project notes are historical.

Claude and Codex share one demo branch, `claude/phase-5`. Check for other changes before pushing. After typechecking and checking the affected screens, push completed work to that branch and verify the Vercel preview deployment. For UI changes that need no database work, start the commit subject with `[ui-only] ` so the preview skips migrations and rehearsal imports.

Before announcing an update, verify that Vercel lists the shared demo address on the new deployment. Keep `main` separate for approved production releases.
