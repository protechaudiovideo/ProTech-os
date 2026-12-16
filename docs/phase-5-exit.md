# Phase 5 exit check: Account Balances

Status on 2026-12-10, branch `claude/phase-5`. **Not ready yet: waiting for the real-site check.** Everything that
can be proven without the real Snap AV, Snap One and Origin sites is done. The last step is to run the readers
against the real sites on the preview, which needs Ben's logins in Vercel (attention item 22).

**Exit check (plan §6, module exit):** every item on the feature list has a passing test, each page matches the
Replit app side by side, and role access is tested. For this module Ben also asked that it **work** (D-33), so the
check adds: each site reads correctly from the real portal.

| Check | Status |
| --- | --- |
| Feature list → tests (`docs/features/account-balances.md`, "Feature → test map") | **Done.** 41 features have passing tests; banks (BAL-029–033) and Rocket Money (BAL-047–051) are not built (D-33); Slack and the health check are replaced by ProTech OS. |
| Side by side with the Replit app (`docs/parity/README.md`, "Phase 5") | **Done.** Same numbers, cards, credit memos and invoice lists; every difference is intended (D-33) or from running the original locally. |
| Role access | **Done.** Admin only; other built-in roles can't open it (server and browser tests). |
| Runs on Vercel | **Done.** The browser packages ship (CI's Vercel startup check). |
| **Real sites** | **Waiting for item 22.** Then each site is run with "Run now" on the preview and its numbers compared with the portal. No payment is submitted (paying is switched off). |

## What "work" means here (D-33)

- Each site is read every 3 hours as its own ProTech OS job, plus Refresh All and Run now.
- A site that fails keeps its last good numbers, and its card says why, from a fixed list: not configured, login
  refused, verification code needed, page changed, site unavailable or timed out, or paused for the day.
- Saved logins are stored encrypted (`DATA_ENCRYPTION_KEY`), and a failure no longer throws them away.
- No more than 8 logins per site per day, and no more than 3 that don't succeed, so an account can't be locked
  out. A verification-code page stops the automatic runs and notifies Ben.
- Snap One's balance adds up every unpaid invoice on every page (the old rule stopped at the first paid one).

## Payments

- Pre-selection follows the SOP: every invoice due through the 15th of next month.
- Over $25,000 the dialog stops and asks Ben to confirm.
- Paying stays switched off until Ben sets `OUTBOUND_ENABLED=true` and `BALANCES_PAYMENTS_ENABLED=true`. Until then
  only Validate (a dry run that never submits) works.
- The CVV is used once and never stored or logged. Only one payment per site can run at a time. An unclear result
  blocks paying those invoices again until a refresh shows they are still open.
