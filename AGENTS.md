# ProTech OS

## Coordinating work

- When a request contains multiple independent tasks, use subagents to work on them in parallel whenever possible. The lead agent coordinates the work and continues the primary task.
- Group related changes together. Give each subagent a clear scope and assign one owner to any shared files that need edits. Handle dependent changes in sequence.
- Keep a checklist of remaining, in-progress, and completed tasks.
- Review each subagent's changes, integrate them, and run relevant tests on the combined result before marking the work complete. Report any checks you could not run.

## Check the source before acting

Open [ProTech | How we work](https://app.notion.com/p/3e4ef63881a68188883ce753a3de9893) for the task, then follow [How assistants use this guide](https://app.notion.com/p/443ef63881a6813494dfc7399d546bd8). When updating company guidance, use [How to document a decision](https://app.notion.com/p/443ef63881a681ca9210d876ea28c79a). Lead with the answer, give links descriptive names and keep lookup codes in the underlying source. Keep changing procedures in one current Notion page and link to it from each role. The private Notion rebuild folder holds recovery copies and installation drafts. Exclude it from routine searches, imports and releases.

For a business decision, start with the current Notion [ProTech Knowledge and File Routes](https://app.notion.com/p/427ef63881a681189c0ec5d0d8e893ea) and [Shared Ops](https://app.notion.com/p/3f0ef63881a68122a3a4e54ba577bf82). Use the applicable procedure and scoped owner decision. With an authorized administrator connection, `business_task_sources` locates relevant pages and rule redirects. Read the current source in Notion with the caller’s existing access. Load only the sections the task needs. A saved copy can explain history. Verify its revision before using it as current.

Check software settings with `business_rules_get` and verify actual outcomes in the responsible system. Preserve signed terms, permissions, exceptions and the difference between a draft, an approval, a submitted action and a verified result. If sources conflict, hold only the disputed action. Record the source, revision, exact affected record and missing evidence before requesting an owner decision. Keep private material off shared screens.

For who handles a task, use the current Shared Ops entry and `docs/grokbot-switch.md`. Keep the existing person or service responsible until the exact handoff, owner approval, fallback and first verified result are recorded. A software release alone does not transfer work. For a decision, check the exact question and the dated answer. Confirm the result in the destination before marking it done. Keep real sends separate from drafting and require explicit instructions to send. If local guides are missing or stale, read the current production copies of `docs/mcp.md`, `docs/grokbot-switch.md` and the relevant feature guide.

## Standing release rule for ProTech OS

- Ben has authorized automatic production releases of completed changes, including their reviewed SQL migrations. Do not ask for another release or migration approval. Respect explicit instructions to hold a change, keep it demo-only, or work read-only.
- Test the requested work before pushing. Keep unrelated edits out. Push only that work to `claude/phase-5` for https://protech-os-demo.vercel.app. Use a `[demo-only]` commit prefix for a held release and never use `[ui-only]` for a change with migrations.
- Verify the demo deployment, the affected feature, and the new changes against the current production branch. Release the tested changes to `main` automatically. Never merge the whole demo branch, force-push, copy demo data into production, or enable historical imports.
- Verify that https://os.protechaudiovideo.com serves the new production revision, check health and the affected feature, and report the result. Fix failed checks or conflicts before continuing. Never treat a push alone as proof of a successful release.

### Release verification

- Let the GitHub workflow `Demo to production` handle ordinary demo pushes. Wait for the Vercel demo check, the production candidate checks, the matching `Release verified demo <full demo SHA>` commit, and the live Vercel deployment. Avoid a second production push.
- For changes to the release tooling itself, follow the same demo and verification sequence. When the workflow cannot publish its own files, release only the verified delta using `bash scripts/release-tree.sh <previous-demo-sha> <tested-demo-sha> <current-main-sha>`, compare the tree, then advance main without force with the same commit subject. Resolve overlapping files individually and retest. See docs/invite-launch.md.

## MCP coverage for Grok and Codex

- For every feature or behavior change, review what Grok and Codex should be able to find, read, submit or test. Update existing tools, descriptions, schemas and tests in the same change. Add a focused tool when useful and explain any deliberate gap. Review existing workflows even when the route path stays the same.
- Use the shared registry and business logic, preserve permissions and audit writes. Keep test sends private and require explicit instructions for real sends. Prefer MCP or its authenticated API mirror for operations.
- Follow `docs/mcp.md` for new routes. Run `npm run check` and relevant permission and behavior tests. After release verify live discovery with the intended credentials when available. Report tool changes and any client refresh or access gaps.
- For ProTech OS operations, check the live MCP tools first in every session. If a tool appears missing or stale, rediscover with `tools/list` using the configured connection. Use a supported authenticated API for a gap when the same caller is authorized. Verify the result by reading it back and record missing workflows. Avoid opening a browser to operate the app unless Ben specifically asks or the action genuinely requires an interactive step. Explain the gap first. Visual verification of UI changes is separate.

## UI review

- Before creating or changing frontend code, read [DESIGN.md](DESIGN.md), the shared guide and [.agents/skills/protech-frontend/SKILL.md](.agents/skills/protech-frontend/SKILL.md). Use this skill automatically. Capture real baseline pages before edits. Use shared tokens and run `npm run design:lint -- <pre-change-sha>` before release.
- After editing, render each affected page with isolated fixtures. Inspect screenshots for alignment, whitespace, hierarchy, safe areas and mobile adaptation. Fix reproducible defects and recapture before finishing. Mark blocked states explicitly. Embed matched phone and desktop results in chat.

- For new pages or changes to existing screens, follow [the shared design guide](docs/design-system/README.md) and the live /design page. Use shared components and tokens. Keep buttons and menus flat. Reserve Liquid Glass for navigation and search bars.
- Follow the daily and on-demand review checklist in that guide. Show matched before-and-after screenshots for every UI change on phone and desktop.
