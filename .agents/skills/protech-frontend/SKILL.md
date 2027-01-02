---
name: protech-frontend
description: Create, modify or review ProTech OS frontend pages, shared controls, CSS, navigation and responsive layouts. Use before any frontend change and again to capture real pages, inspect visual quality, repair defects and verify screenshots. Excludes backend-only changes.
---

# ProTech frontend

## Before editing
- Work at the app root containing package.json. Read DESIGN.md and docs/design-system/README.md first, plus the applicable AGENTS.md. If a checkout is incomplete use the clean current project revision. Inspect the live component examples on the local /design route.
- List affected routes, roles, narrow states, portals and consumers of shared styles. Use docs/design-system/surface-coverage.md and search actual imports. Choose shared components and tokens. Check for conflicting global selectors and local overrides.
- Use the repository Playwright setup with a disposable local E2E database and outbound delivery disabled. Use fixture users only. Start the local app with the same E2E_PORT and E2E_DATABASE_URL as the inspector. Never capture real customer data. Keep output outside source control.

## State checklist
Before capturing, follow the evidence matrix in docs/design-system/README.md. List each applicable state for each affected route and authorized role. A page visit covers only the state that actually rendered. Screen empty and filtered cases separately. Check changes in density when optional children disappear. A missing or broken page is a failed capture. Keep skipped or inaccessible work pending with a reason.

## Render and repair
Use a separate directory for each route, role, theme and state. Replace the route and ready selector with the screen being edited. For example, with the isolated server already running, execute from the project root:

```sh
npm run design:inspect -- /design before .tmp/design/kit-dark --user admin@e2e.test --ready '[data-testid=design-button-primary]' --theme dark
```

- Capture before editing. For new routes use the `new` phase once rendered and document the missing baseline. After editing rebuild or refresh the server and run the identical command with `after`. Repeat in light mode. Add `--focus SELECTOR` to scroll to a specific example or repeated `--click SELECTOR` options to reproduce safe interactions. For dialogs, scrolled states or flows requiring actions, drive them in a focused Playwright test and screenshot the actual state at each size. Assert the intended route and state, including when access is gated.
- Open the PNGs and inspect at full size. Compare leading edges, vertical rhythm, whitespace, order of attention, first record, visible count, overflow, clipped labels, icons and status baselines. Use a regular iPhone-sized WebKit viewport (402 × 874 CSS pixels) for primary phone screenshots. Cross-check a similar Android phone in Chromium (412 × 915). Show the Android pair when behavior differs. Skip mini and very small phones in routine visual reviews. Keep targeted regression tests, but do not redesign a screen solely for tiny widths. Retain 820px tablet and 1440px desktop checks. Inspect short windows, keyboard, safe areas, zoom, long data and reduced motion. Exercise tab, Escape, back, menus, selection and touch as applicable. Geometry checks supplement visual judgment.
- Reproduce issues against the baseline. Fix confirmed defects immediately in the smallest shared component or layout responsible. Preserve density and behavior. Repeat capture and comparison for each affected state until clean. If blocked, identify the exact unverified state and leave it pending. Do not hide a failure with clipping or blanket spacing.
- Run `npm run design:lint -- HEAD` against local edits (use the pre-change SHA for committed changes), `npm run check`, the relevant behavior tests and tests/e2e/ui-policy.spec.ts. Check design tokens and representative consumers whenever a shared role changes. Follow AGENTS.md release checks. Report actual routes, browser emulation, fixes and skipped checks. Embed labeled before and after images for both phone and desktop directly in chat.

The inspector also runs checkLayout from scripts/check-layout.mjs. Review every warning for competing search fields, redundant controls, vertical clearance and repeated commands. Treat failed stack spacing, a page error boundary or an offscreen dialog action as blockers. Verify a fix in both sizes with the same data and record visible row changes. Use LAYOUT_SCREENSHOTS=1 with tests/e2e/layout-interactions.spec.ts for repeatable transitions.
