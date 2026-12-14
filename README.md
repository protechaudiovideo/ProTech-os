# ProTech OS

One CRM for ProTech Audio & Video, built around the customer. See `PROTECH_OS_PLAN.md` for the plan, `docs/architecture.md` for how it is built, and `docs/features/` for the feature lists every module must pass.

## Demo updates

Claude and Codex share one demo branch, `claude/phase-5`. Check for other changes before pushing. After typechecking and checking the affected screens, push completed work to that branch and verify the Vercel preview deployment. For UI changes that need no database work, start the commit subject with `[ui-only] ` so the preview skips migrations and rehearsal imports.

Use the team's shared demo address for testing. Check which deployment it serves before announcing an update. Keep `main` separate for approved production releases.
