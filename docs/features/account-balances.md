# Account Balances — feature list

Repo `protechaudiovideo/protech-account-balances` @ da900e8 · Replit app "Acount Balances" · Template B
Status: approved baseline (D-18); rebuilt to work in Phase 5 (D-33). See "ProTech OS status" at the end.

Paths below are relative to the repo root. API server code is in `artifacts/api-server/src/` (shortened to `api/`), the dashboard in `artifacts/dashboard/src/` (shortened to `web/`). Replit and GitHub code are identical (only comments differ), so every reference holds for both.

## Summary

A private dashboard that shows how much ProTech owes its three main distributors (Snap AV, Snap One Partner Store, Origin Acoustics) and the balances of bank and credit accounts linked through Plaid. A robot browser (Playwright) logs in to each distributor website every three hours, reads the balance, credit limit, open invoices, saved cards and credit memos, and lets Ben pay Snap AV and Origin invoices from the dashboard. It also posts balance changes and a 3-day summary to Slack and pushes the combined vendor total into Rocket Money. Used by Ben (one user, no login). The plan says to port it as-is now and redesign later because it is unreliable; the reasons are in the audit (A-BAL-03 to A-BAL-07, A-BAL-23).

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` | `web/pages/home.tsx` | Header "ProTech Account Dashboard", last-updated time, Rocket Money sync badge, **Refresh All** button with top progress bar; total balance due card ("N of M accounts loaded", "partial" label); one card per distributor (balance due, available credit, credit memos, credit limit, fetched time, error box, "View invoices (N open)"); "Bank & credit accounts" section grouped by bank with **Connect a bank / Add another bank** and disconnect buttons. Dark theme only. |
| `/invoices/:portalId` | `web/pages/invoices.tsx` | Open invoices for one distributor: total open, count, **Pay invoices** button (Snap AV and Origin only); sortable table on tablet/desktop (Invoice #, P.O. Name, Issued, Due, Amount, Balance, total row); stacked cards with sort pills on phones; past-due rows highlighted; error and empty states. |
| (dialog) | `web/components/PayInvoicesDialog.tsx` | Pick invoices (past-due pre-ticked), pick saved card, type CVV, see total / credit applied, Pay or Validate (dry run), result banner. |
| (dialog) | `web/components/RocketMoneySessionDialog.tsx` | "Connect Rocket Money": 3 steps, copyable devtools snippet, paste box, Verify & connect. |
| (Plaid modal) | `web/components/connect-bank-button.tsx` | Plaid Link window (third-party UI) opened automatically after the link token arrives. |
| any other | `web/pages/not-found.tsx` | 404 page. |

`artifacts/mockup-sandbox/` is Replit's design-canvas template (route `/__mockup`); it is not part of the app.

## Data

The app has **no database tables** (`lib/db/src/schema/index.ts` is the empty template; `DATABASE_URL` is required by `lib/db` but never queried). All state lives in files on the server disk:

| Store | What it holds | Notes |
| --- | --- | --- |
| `data/snapshot.json` (`api/state/snapshotPersistence.ts:18`) | Last full snapshot: portals (balances, invoices, saved-card labels/last-4, credit memos), bank accounts, connected banks, Rocket Money sync status | Warm cache so a restart does not blank the dashboard. Path is relative to the process working directory, or `API_SERVER_DATA_DIR`. |
| `data/sessions/{snapav,snapone,origin,rocketmoney}.json` (`api/lib/sessionStore.ts:25`) | Saved browser sessions (cookies, local storage) per site | Secrets. Rocket Money's session is the only way that sync can log in. |
| `data/periodic-slack-report.json` (`api/lib/periodicBalanceReport.ts:9`) | `lastSentAt` of the 3-day Slack report | Drives the 3-day cadence. |
| `.local/balance-history.json` (`api/state/balanceHistory.ts:5`) | Last seen value per tracked balance (`portal:<id>`, `plaid:<accountId>`) | Used to detect changes for Slack. |
| `.local/plaid-items.json` (`api/state/plaidItems.ts:5`) | Linked Plaid items: item id, **access token**, institution id/name, added date | Secret, stored in plain text. Excluded from the deploy image by `.replitignore`, so production keeps its own copy. |
| In memory (`api/state/snapshotCache.ts`, `api/lib/refreshService.ts`, `api/lib/sessionStore.ts`) | Current snapshot, refresh lock, Rocket Money push queue, session version counters | Lost on restart (snapshot re-hydrated from disk). |

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Snap AV website (Playwright) | Balance, invoices, saved cards, paying invoices | `SNAPAV_USERNAME`, `SNAPAV_PASSWORD` | Railway worker running Playwright (plan §5 "Playwright scraping → a Railway worker if still needed"); credentials in that worker's secrets |
| Snap One Partner Store (Playwright) | Invoices and computed balance | `SNAPONE_USERNAME`, `SNAPONE_PASSWORD` | Same Railway worker |
| Origin Acoustics dealer portal (Playwright) | Balance, invoices, saved cards, credit memos, paying invoices | `ORIGIN_USERNAME`, `ORIGIN_PASSWORD` | Same Railway worker |
| Chromium on Replit (Nix `pkgs.chromium` in `replit.nix`) | Browser binary | `REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE` (optional), `SCRAPER_BLOCK_HEAVY_RESOURCES` (optional) | Chromium inside the Railway worker image |
| Plaid | Link banks, read balances | `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` (default `sandbox`) | Plaid called from ProTech OS server on Vercel; keys in Vercel (plan §9 lists Plaid keys); access tokens in Neon (encrypted) |
| Slack via Replit connector (`@replit/connectors-sdk`, `.replit` `integrations = ["slack:1.0.0"]`) | Balance-change posts and 3-day report | `SLACK_CHANNEL` (default `#account-balances`) | Slack webhook / bot token stored in Vercel (plan §9 "Slack webhooks") |
| Rocket Money web app (Playwright, pasted session) | Push combined vendor total into a manual liability account | `ROCKETMONEY_EMAIL` (only used as a "configured" flag), `ROCKETMONEY_PASSWORD` (unused) | Railway worker; session stored encrypted in Neon instead of disk |
| In-process timer (`setTimeout`) | 3-hour refresh, retries, 3-day report | — | Vercel Schedule that calls the Railway worker (plan §5 "Background jobs") |
| Local disk (`data/`, `.local/`) | All state (see Data) | `API_SERVER_DATA_DIR` (optional) | Neon tables under a `balances` schema; nothing on disk |
| Replit Postgres | Required by template, unused | `DATABASE_URL` | Not needed |
| Server basics | Port, logging | `PORT`, `NODE_ENV`, `LOG_LEVEL`, `BASE_PATH` (dashboard) | ProTech OS shell |

## Features

### Dashboard and refresh

#### BAL-001 Total vendor balance due
- **What:** The top card adds up "Balance Due" from every distributor that loaded successfully and shows it in large type. If some failed, the label says "(partial — see card errors)"; it always says "N of M accounts loaded". Shows "—" when none loaded.
- **Why:** Code comment: "surfacing a partial total is more useful than blocking the number on every portal succeeding, but we mark it partial" (`web/pages/home.tsx:189-192`).
- **Where:** `web/pages/home.tsx:193-201`, render ~`:250-275`.
- **Proof:** Browser test with a fake snapshot (2 ok + 1 error) shows the summed total, "partial" label and "2 of 3".

#### BAL-002 Distributor cards
- **What:** One card per distributor showing balance due, available credit, credit limit (or "—" when the site does not provide it), "fetched N minutes ago", skeletons while pending, and a red error box with the error text when the scrape failed. Each card has "View invoices (N open)", also in the error state.
- **Why:** "—" vs `$0.00` distinguishes "not provided" from a real zero (`web/pages/home.tsx:15-19`).
- **Where:** `web/pages/home.tsx:280-420`; `TimeAgo` `:38-54` (updates every minute).
- **Proof:** Browser test with fake snapshot for ok / pending / error portals; screenshot match.

#### BAL-003 Credit memos on the card
- **What:** When a distributor has open credit memos (only Origin today), the card lists each memo number and remaining amount with the note "Applied before your card is charged."
- **Why:** Origin draws credits down before charging the card, so Ben sees what will be used (comment `web/pages/home.tsx` ~`:345-352`; Notion "SnapAV (ADI) Dealer Ordering: How We Do It" https://app.notion.com/p/3f7ef63881a681509da5cc3d89210bca: "Apply all available credits and credit memos first, then pay the remainder by card").
- **Where:** `web/pages/home.tsx` ~`:345-375`.
- **Proof:** Browser test with a snapshot containing 2 Origin memos.

#### BAL-004 Refresh All (manual refresh)
- **What:** The button calls `POST /api/account-refresh`, which re-scrapes all three distributors and refreshes all Plaid banks at the same time and returns the new snapshot. The old numbers stay on screen while it runs (button spins, thin progress bar crawls to 85% over ~18 s, then completes).
- **Why:** "wiping them to skeletons for ~60s while the scrapers run is what made the dashboard feel blank every time" (`web/pages/home.tsx:203-208`).
- **Where:** `api/routes/accounts.ts:18` (`POST /api/account-refresh`), `api/lib/refreshService.ts:80` (`runRefreshOnce`), `api/lib/refreshAll.ts:11`; `web/pages/home.tsx:111` (progress bar), `:175` (`handleRefresh`).
- **Proof:** Server test with fake scrapers: POST returns a snapshot with all three portals and banks.

#### BAL-005 Cached snapshot endpoint, never HTTP-cached
- **What:** `GET /api/account-data` returns the current in-memory snapshot instantly with `Cache-Control: no-store`.
- **Why:** Without it the browser got a 304 and showed a stale "pending" body right after a server restart (`api/routes/accounts.ts:8-13`).
- **Where:** `api/routes/accounts.ts:7`.
- **Proof:** Server test asserts the header and body.

#### BAL-006 Snapshot survives a restart
- **What:** Every snapshot change is written to `data/snapshot.json` (atomic temp file + rename, mode 600). At boot the server loads it before it starts listening.
- **Why:** "every server restart blanked the dashboard for ~45 s while the three portals re-scraped" (`api/state/snapshotPersistence.ts:3-8`; `api/index.ts:20-23`).
- **Where:** `api/state/snapshotPersistence.ts:34,71`; `api/state/snapshotCache.ts:24,38,58`; `api/index.ts:24-45`.
- **Proof:** Server test: write snapshot, restart module, `GET /api/account-data` returns it.

#### BAL-007 One browser job at a time; duplicate refreshes share one run
- **What:** Manual refresh, scheduled refresh and retries go through one queue. Two refresh requests at once share the same run and result. A manual refresh that arrives during a retry waits, then runs a full refresh.
- **Why:** Long comment "Locking model" (`api/lib/refreshService.ts:29-50`): Chromium jobs must not overlap; manual refresh promises fresh banks too.
- **Where:** `api/lib/refreshService.ts:52-117`.
- **Proof:** Server test: two concurrent POSTs call the fake scraper once.

#### BAL-008 Automatic refresh every 3 hours (with jitter)
- **What:** 30 seconds after boot the server refreshes everything, then again every 3 hours ± up to 10 minutes. The next run is scheduled only after the previous one finishes.
- **Why:** Jitter because "vendor anti-bot systems flag clockwork-regular traffic" (`api/lib/scheduler.ts:7-12`); recursive timer so "a hung run can never cause future runs to be silently skipped" (`:55-61`).
- **Where:** `api/lib/scheduler.ts:6-75`; started in `api/index.ts:43`.
- **Proof:** Server test with fake timers: first run at 30 s, next between 2h50m and 3h10m.

#### BAL-009 Retry failed distributors inside the same 3-hour slot
- **What:** After a scheduled refresh, any distributor that failed is retried after 90 s and again after 180 s. A retry only replaces error results; good results are kept. It stops early if a manual refresh already fixed the failures.
- **Why:** "scheduled refresh has no user, so a transient vendor anti-bot block would lock in stale data for a full 3-hour slot unless we retry" (`api/lib/refreshService.ts:233-248`).
- **Where:** `api/lib/refreshService.ts:197-300` (`RETRY_BACKOFFS_MS` `:231`).
- **Proof:** Server test with a fake scraper that fails once then succeeds.

#### BAL-010 Shared, disguised browser
- **What:** One headless Chromium per refresh is shared by the three distributors, each in its own isolated context. It uses a stealth plugin, a fixed desktop Chrome user agent, 1366×900 viewport, en-US, New York time zone, and 45 s page timeouts. If the shared launch fails, each distributor launches its own.
- **Why:** Saves 1–2 s per portal (`api/scrapers/index.ts:45-52`); stealth because Snap AV "silently rejects headless submissions" (`api/scrapers/runner.ts:4-10`).
- **Where:** `api/scrapers/index.ts:44-102`, `api/scrapers/runner.ts:34-45,89-96,193-218`.
- **Proof:** Worker test: launch options and context options match.

#### BAL-011 Skip images and media while scraping (not on Origin)
- **What:** Image and video requests are blocked to speed up pages, except on Origin. Can be turned off with `SCRAPER_BLOCK_HEAVY_RESOURCES=false`.
- **Why:** Speed (1–4 s per page); Origin's login "bounce[s] back to the SC login page" if images are blocked (`api/scrapers/origin.ts:42-48`); fonts kept because Origin waits for icon fonts (`api/scrapers/runner.ts:98-108`).
- **Where:** `api/scrapers/runner.ts:109-129`; `api/scrapers/origin.ts:48` (`disableResourceBlocking`).
- **Proof:** Worker test: route handler aborts `image` for Snap AV, not for Origin.

#### BAL-012 Reuse saved logins
- **What:** After a successful scrape or payment the browser session is saved per site; the next run starts from it and skips the login form if still valid. If a run that started from a saved session fails, that session is deleted so the next run logs in fresh.
- **Why:** Saves 3–8 s per portal (`api/lib/sessionStore.ts:3-7`); deleting "so the next refresh starts clean instead of repeating the same doomed reuse" (`api/scrapers/runner.ts:297-303`).
- **Where:** `api/lib/sessionStore.ts:76-178`; `api/scrapers/runner.ts:193-218,266-276,297-303,381-400`.
- **Proof:** Worker test with fake storage: second run receives saved state; failure clears it.

#### BAL-013 Find a working Chromium
- **What:** Uses `REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE` only if that file is executable, else the system `chromium`, else Playwright's bundled browser. `postinstall` downloads Chromium if none is found.
- **Why:** Agent memory "Browser runtime portability": production inherited a workspace-only path that did not exist "All vendor refreshes failed" (Replit `.agents/memory/browser-runtime.md`).
- **Where:** `api/scrapers/runner.ts:58-81`; `artifacts/api-server/package.json` (`ensure-chromium`, `postinstall`).
- **Proof:** Worker test with a bogus env path falls back to system discovery.

#### BAL-014 Missing login settings shown as a card error
- **What:** If a distributor's username or password setting is missing, that card shows "Missing credentials. Set Replit Secrets X and Y." without launching a browser.
- **Why:** Inferred: tells Ben exactly which setting to add.
- **Where:** `api/scrapers/runner.ts:178-191,226-242`.
- **Proof:** Server test with env unset.

### Distributor sources (how each is fetched)

#### BAL-015 Snap AV — login
- **What:** Opens the Snap AV "AjaxTermsBalance" (account balance) page. If it lands there, the saved session is still good. Otherwise it fills the *visible* `logonId` / `logonPassword` fields on the LogonForm page it was redirected to, presses Enter and waits to be sent back; if it is not, it fails with the page's error text. Dismisses the OneTrust cookie banner.
- **Why:** The page has a hidden duplicate header form; `:visible` picks the real one (`api/scrapers/snapav.ts:7-9,66-67`). Note: Notion SOP says never use `/shop/LogonForm` because it "fails with incorrect logon ID or password" and to use the header Login dropdown instead (Notion "SnapAV (ADI) Dealer Ordering: How We Do It", https://app.notion.com/p/3f7ef63881a681509da5cc3d89210bca). See audit A-BAL-23.
- **Where:** `api/scrapers/snapav.ts:28-94` (`loginAndOpenBalance`), `:280-290` (`dismissCookieBanner`).
- **Proof:** Worker test against a saved HTML fixture of both pages; live check only by Ben.

#### BAL-016 Snap AV — balance, credit limit, available credit
- **What:** Reads the page text. The labels "Credit Limit, Balance Due, Past Due, Available Limit" appear first and the four dollar values after them, so values are matched by position. Past Due is read but not shown. Fails the card if none of the three values is found.
- **Why:** Labels and values are in two grid columns, not side by side (`api/scrapers/snapav.ts:100-105,292-301`); `indexOf` not `lastIndexOf` because "Past Due" appears again in the aging table.
- **Where:** `api/scrapers/snapav.ts:96-118,302-319`.
- **Proof:** Same-data comparison: parse a saved page text and compare to the Replit result.

#### BAL-017 Snap AV — open invoices
- **What:** Finds the "Account Activity" table (header contains Number, Issue Date, Remaining) on the same page and reads each row: invoice number, P.O. name, issue date, due date (M/D/YY), original amount, remaining balance. Credit-memo rows are skipped. A failure here leaves the list empty but keeps the balance.
- **Why:** Rows contain a hidden detail panel that repeats the data, so the regex anchors on the start of the row (`api/scrapers/snapav.ts:189-199`); credit memos "net into the balance, not separate AR rows" (`:245-247`).
- **Where:** `api/scrapers/snapav.ts:120-129,200-278`.
- **Proof:** Fixture test on saved table HTML.

#### BAL-018 Snap AV — saved cards
- **What:** Reads the card dropdown (`select#termsbalance-cc-dropdown`); each option like "VISA1234" becomes brand + last 4 + the option value used later to pick the card.
- **Why:** Needed to offer "Pay invoices" (`api/scrapers/snapav.ts:131-133`).
- **Where:** `api/scrapers/snapav.ts:146-187`.
- **Proof:** Fixture test.

#### BAL-019 Snap One Partner Store — login and reaching invoices
- **What:** Opens `/profile/`; if a login form shows, goes to `/profile/login`, fills email and password, then back to `/profile/`. Hides the `navigator.webdriver` flag. Clicks the "My invoices" link (tries six link variants); if none is visible it tries direct navigation and fails with URL/title/first 200 characters of the page if that is not the invoices page.
- **Why:** "/profile/invoices/ is guarded by a Cloudflare bot challenge when navigated to directly, but it loads cleanly when reached by clicking the My invoices link" (`api/scrapers/snapone.ts:3-7`); link text "has drifted in the past" (`:86-96`).
- **Where:** `api/scrapers/snapone.ts:37-151`.
- **Proof:** Fixture test; live check by Ben.

#### BAL-020 Snap One — balance due is computed from invoices
- **What:** Walks invoice rows newest first, adding each "outstanding" amount (the 3rd dollar figure in the row) until it meets the first $0.00 row; clicks "Show next 10" up to 20 times. No invoices at all means $0.00, not an error.
- **Why:** The site shows no balance; "Per the user's instructions … Sum every outstanding balance until the first $0.00 — once you hit a paid invoice, every older invoice is also paid" (`api/scrapers/snapone.ts:9-19`). Rule risk: see audit A-BAL-07.
- **Where:** `api/scrapers/snapone.ts:153-211,218-288` (`SHOW_MORE_LIMIT` `:160`).
- **Proof:** Same-data comparison on saved page text (multi-page).

#### BAL-021 Snap One — fixed $35,000 credit limit
- **What:** Credit limit is always shown as $35,000.00 and available credit as $35,000 minus the computed balance (never below 0).
- **Why:** "Snap One does not display the dealer's credit limit anywhere on the portal, so it's hardcoded to the user's negotiated $35,000 line" (`api/scrapers/snapone.ts:182-184`).
- **Where:** `api/scrapers/snapone.ts:182-211`.
- **Proof:** Unit test on the calculation.

#### BAL-022 Snap One — invoice rows, Net 30 due dates
- **What:** Each open invoice keeps its INV number, issue date, SO/PO reference, total and outstanding; the due date is issue date + 30 days (calendar math in UTC).
- **Why:** "The user has confirmed their account is Net 30" and the page has no due dates (`api/scrapers/snapone.ts:272-276`); UTC math so daylight saving cannot shift the date (`:295-299`).
- **Where:** `api/scrapers/snapone.ts:252-288,300-313`.
- **Proof:** Unit test (e.g. Jan 31 + 30 days).

#### BAL-023 Origin Acoustics — login
- **What:** Only when a saved session exists, opens the balance page first and returns if no login field shows. Otherwise (cold path) opens `/dealer-login/`, fills email/password, clicks "Sign In" and waits.
- **Why:** Probing on a cold run lands on a different login page whose fields do not match, which caused a "misleading Logged in but could not find balance" error (`api/scrapers/origin.ts:59-74`); "Origin's WP↔SuiteCommerce handshake is fragile" (`:96-98`).
- **Where:** `api/scrapers/origin.ts:56-120`.
- **Proof:** Fixture test; live check by Ben.

#### BAL-024 Origin — balance, credit limit, available credit
- **What:** Always re-opens the `#balance` page, waits for "Outstanding Balance / Credit Limit / Account Balance" text, then reads the first dollar amount within 80 characters after the labels (balance tries 4 label names; "Available" alone needs the amount within 30 characters).
- **Why:** The post-login redirect drops the `#balance` hash so the pane never renders without re-navigating (`api/scrapers/origin.ts:125-131`); "Available" alone collides with words like "Available Items" (`:150-152`).
- **Where:** `api/scrapers/origin.ts:122-166,592-608`.
- **Proof:** Same-data comparison on saved page text.

#### BAL-025 Origin — open invoices
- **What:** Opens `#/invoices` and reads each selectable row: invoice number (tranid), amount, issue date, due date. Balance is set equal to the amount. Dates are parsed without going through JavaScript dates.
- **Why:** Use the human-friendly number "because that's what the user sees" (`api/scrapers/origin.ts:222-224`); date parsing avoids "Apr 24, 2026 … becomes 2026-04-23" in US time zones (`:555-561`).
- **Where:** `api/scrapers/origin.ts:212-284,564-590`.
- **Proof:** Fixture test.

#### BAL-026 Origin — saved cards
- **What:** Opens `#creditcards`, reads each card's id, brand and last 4, removes duplicates, puts the default card first.
- **Why:** The card id is what the payment wizard needs (`api/scrapers/origin.ts:294-298`); the page "can render the same card multiple times" (`:344-345`).
- **Where:** `api/scrapers/origin.ts:286-372`.
- **Proof:** Fixture test.

#### BAL-027 Origin — credit memos (via the payment wizard, never submitted)
- **What:** If there are open invoices, ticks every invoice, opens "Make a Payment", continues to step 2, reads the credit-memo rows (number, original amount, remaining amount), then navigates away without submitting.
- **Why:** Origin has no credit-memo list page; credits only appear in the wizard, and only for ticked invoices, so all are ticked ("verified in production: ticking just the first invoice produced an empty … article") (`api/scrapers/origin.ts:374-396`).
- **Where:** `api/scrapers/origin.ts:186-199,397-541`.
- **Proof:** Fixture test; assert no submit click.

#### BAL-028 Money text normalization
- **What:** Dollar text like "$1,234.56", "-$50", "(12.00)" is normalized to "$1,234.56" style strings; negative and parenthesized amounts become "-$…".
- **Why:** Portals format money differently (inferred).
- **Where:** `api/scrapers/runner.ts:418-436`; duplicate in `api/scrapers/snapav.ts:321-329`.
- **Proof:** Unit tests (see audit A-BAL-10/11 for known edge cases to keep or fix).

### Banks (Plaid)

**Not built now (Ben, D-33):** the bank and credit accounts section is out of scope for Phase 5; no Plaid code is in ProTech OS.

#### BAL-029 Connect a bank — Not built (D-33)
- **What:** "Connect a bank" gets a link token from the server, opens Plaid Link automatically, then sends the public token (plus institution id/name) to the server, which exchanges it for an access token, looks up the bank name if missing, saves the item, and immediately loads its balances.
- **Why:** "Eagerly refresh so the freshly linked accounts show up immediately" (`api/routes/plaid.ts:102`); fixed Plaid user id because "we don't have user auth" (`:25-27`).
- **Where:** `api/routes/plaid.ts:16` (`POST /api/plaid/link-token`), `:45` (`POST /api/plaid/exchange`); `api/state/plaidItems.ts:58`; `web/components/connect-bank-button.tsx:41-123`.
- **Proof:** Server test with a fake Plaid client; browser test with Plaid Link stubbed.

#### BAL-030 Bank balances on every full refresh — Not built (D-33)
- **What:** For each linked item, calls Plaid "accounts balance" in parallel and maps each account (name, last 4, type, subtype, current, available, limit, currency). A failing item shows its error on that bank's card; others still load.
- **Why:** Inferred: one bad bank connection should not hide the others.
- **Where:** `api/lib/plaidAccounts.ts:84-180`; called from `api/lib/refreshAll.ts:14`.
- **Proof:** Server test with fake Plaid (one ok, one error).

#### BAL-031 Bank & credit accounts section — Not built (D-33)
- **What:** Banks grouped by institution (A–Z), each with last-fetched time, account count, error banner, and one tile per account (current/available; credit cards also show limit). Empty state invites connecting a bank.
- **Why:** Groups seeded from connected banks "so freshly-linked items with zero accounts (or in error) still render" (`web/components/bank-accounts-section.tsx:43-44`).
- **Where:** `web/components/bank-accounts-section.tsx:37-312`.
- **Proof:** Browser test with fake snapshot.

#### BAL-032 Disconnect a bank — Not built (D-33)
- **What:** Trash button asks "Disconnect X? Its accounts will stop syncing.", then the server revokes the item at Plaid (best effort), forgets it locally and refreshes banks. Works locally even if Plaid keys are gone.
- **Why:** "either step failing shouldn't block the user from disconnecting" (`api/routes/plaid.ts:145-146`).
- **Where:** `api/routes/plaid.ts:127` (`DELETE /api/plaid/items/:itemId`); `web/components/bank-accounts-section.tsx:183,232`.
- **Proof:** Server test: 204, item removed, revoke called.

#### BAL-033 Plaid settings — Not built (D-33)
- **What:** Plaid environment from `PLAID_ENV` (sandbox default; development/production allowed); products requested `auth` + `transactions`; US only; English; app name "ProTech Account Dashboard". If keys are missing, link returns 503 and banks are simply empty.
- **Why:** Inferred defaults.
- **Where:** `api/lib/plaid.ts:14-53`; `api/routes/plaid.ts:17-22`; `api/lib/plaidAccounts.ts:116-118`.
- **Proof:** Server test without keys returns 503.

### Invoices and payments

#### BAL-034 Open-invoices page
- **What:** Lists one distributor's open invoices with total and count; default sort by due date (soonest first, missing dates last); click headers (desktop) or pills (phone) to sort by invoice #, issued, due or balance; past-due rows red with a "Past due" tag; P.O. Name column; total row.
- **Why:** Due/Balance/P.O. Name are "the three things the user actually cares about" (`web/pages/invoices.tsx` ~`:303-308`); past-due uses local midnight so "today" is not shown as past due in the US (`web/components/PayInvoicesDialog.tsx:55-61`).
- **Where:** `web/pages/invoices.tsx:38-62,72-118,151-546`.
- **Proof:** Browser test with fixed invoices at desktop and phone widths.

#### BAL-035 Invoices page error and empty states
- **What:** Unknown portal id → "Account not found"; portal failed → explanation and "Try Refresh All"; no invoices → explains it may be "not wired up yet".
- **Why:** Inferred.
- **Where:** `web/pages/invoices.tsx:244-282`.
- **Proof:** Browser test.

#### BAL-036 Pay invoices dialog
- **What:** Available for Snap AV and Origin when there are invoices and at least one saved card. Past-due invoices are pre-ticked; first saved card pre-selected; CVV (3–4 digits, password field, "Never saved"). Shows total, credit applied first (Origin) and card to be charged. Page behind the dialog cannot scroll. Buttons disabled while paying.
- **Why:** Pre-tick past-due (comment `:93-94`); scroll lock for mobile Safari (`:110-124`).
- **Where:** `web/pages/invoices.tsx:163-167,533-543`; `web/components/PayInvoicesDialog.tsx:81-721` (defaults `:102`, `canSubmit` `:202`, `onSubmit` `:249`).
- **Proof:** Browser test in dry-run mode.

#### BAL-037 Credit-only Origin payment
- **What:** If Origin credit memos cover the whole selected amount, the card picker and CVV are hidden, a green banner explains "$0.00 will be charged", and the request is sent with no card. The server refuses if Origin still asks for a card.
- **Why:** "Origin's wizard hides the PaymentMethod selector entirely when applied credit memos cover the full balance" (`api/routes/origin.ts:7-16`).
- **Where:** `web/components/PayInvoicesDialog.tsx:170-196,256-266,403-454`; `api/routes/origin.ts:17-57`; `api/scrapers/originPayment.ts:113-122,321-339`.
- **Proof:** Server test of the body rules; worker fixture test.

#### BAL-038 Dry run
- **What:** Opening the page with `?dryRun=true` makes the dialog send `dryRun: true`; the server walks the whole flow but never clicks the final submit, and the dialog shows "Validate" / "Dry run complete — would have paid …".
- **Why:** "This guarantees the e2e test suite never accidentally posts a real charge" (`web/components/PayInvoicesDialog.tsx:25-27`).
- **Where:** `web/components/PayInvoicesDialog.tsx:28-38`; `api/scrapers/snapavPayment.ts:285`; `api/scrapers/originPayment.ts:473`.
- **Proof:** Worker test: dry run never clicks submit.

#### BAL-039 Pay Snap AV invoices (browser automation)
- **What:** `POST /api/snapav/pay` logs in, ticks each invoice checkbox (by document id), checks the "Total Payment Due", clicks "Continue to Payment", picks Credit Card, selects the saved card (by value, else by label), types the CVV slowly, re-reads the total, then submits. It reports success only with a confirmation number, or a page change plus success wording. Snap AV's "already processed a payment" banner is reported as an error saying the card was NOT charged and to pay on snapav.com. Other outcomes return clear "verify on snapav.com before retrying" errors.
- **Why:** The "already processed" banner is Snap AV's anti-fraud block, not a real duplicate (`api/scrapers/snapavPayment.ts:40-47,68-93`); "We require POSITIVE evidence of success before returning ok — never assume" (~`:295-298`).
- **Where:** `api/routes/snapav.ts:9-68`; `api/scrapers/snapavPayment.ts:98-490`.
- **Proof:** Worker fixture tests (dry run, blocked banner, success page, no change); no live charges in tests.

#### BAL-040 Pay Origin invoices (browser automation)
- **What:** `POST /api/origin/pay` logs in, ticks the invoices by number, opens the payment wizard, continues to review, leaves Origin's auto-applied credit memos ticked (credits first), and if a card is still needed selects Credit/Debit, clicks the chosen saved card, **verifies that card is really selected** (retries once, else aborts), types the CVV, reads the total, then submits. Statuses: ok, error, already_paid (Origin's duplicate wording; "not proof a prior attempt actually charged"). Returns credit applied and whether the card was charged.
- **Why:** "the user wants available credit to be applied first and the saved card only charged for whatever balance remains" (`api/scrapers/originPayment.ts:237-241`); card check so "we could silently charge the dealer's default card" never happens (`:393-397`). Matches Notion rule "Apply all available credits and credit memos first, then pay the remainder by card" (SnapAV Dealer Ordering page, link above).
- **Where:** `api/routes/origin.ts:59-108`; `api/scrapers/originPayment.ts:100-680`.
- **Proof:** Worker fixture tests for credit-only, partial credit, wrong-card guard, already-paid.

#### BAL-041 Payment result in the dialog
- **What:** Success: green banner with amount, credit applied text and confirmation number, then the dashboard data reloads. Already-paid: amber warning that payment status is unknown and to check the site and card statement. Error: red banner with the message.
- **Why:** "Only refresh on a confirmed success … already_paid … does NOT prove a previous attempt actually charged the card" (`web/components/PayInvoicesDialog.tsx:212-215`).
- **Where:** `web/components/PayInvoicesDialog.tsx:207-237,534-633`.
- **Proof:** Browser test with stubbed responses.

#### BAL-042 CVV never stored or logged
- **What:** CVV is checked (3–4 digits), removed from the request body after validation, never logged (request logging prints only method/URL/status), and scrubbed from any error or page text before logging.
- **Why:** "we never want CVV in logs" (`api/routes/snapav.ts:33-36`, `api/routes/origin.ts:75-78`).
- **Where:** `api/app.ts:9-26`; `api/routes/snapav.ts:37-43`; `api/routes/origin.ts:77-83`; `redactCvv` in `api/scrapers/snapavPayment.ts` (end of file) and `api/scrapers/originPayment.ts:756-760`.
- **Proof:** Server test: log output contains no CVV.

#### BAL-043 Human-like timing during payments
- **What:** Random pauses between clicks, slow typing of the CVV, scroll/hover before the submit click.
- **Why:** "many anti-bot systems look for sub-second perfect-cadence button clicks" (`api/scrapers/snapavPayment.ts:60-62`).
- **Where:** `api/scrapers/snapavPayment.ts:63-66`; `api/scrapers/originPayment.ts:89-92`.
- **Proof:** Worker test asserts waits are called (with a fake clock).

### Notifications (Slack)

#### BAL-044 Slack message when a balance changes
- **What:** After every full refresh (manual or scheduled), each distributor's balance due and each Plaid **credit** account's current balance is compared with the last recorded value. Changes are posted in one message: "*Name*: old → new ▲/▼ +$delta", headed "Scheduled/Manual refresh detected balance changes:". The first time a balance is seen it is recorded silently. Slack failures never break the refresh.
- **Why:** Checking/savings are skipped because "those balances move all the time and would create notification noise" (`api/lib/balanceNotifier.ts:72-74`).
- **Where:** `api/lib/balanceNotifier.ts:56-128`; `api/state/balanceHistory.ts:103-160`; called from `api/lib/refreshService.ts:101`.
- **Proof:** Server test with fake Slack: second refresh with a changed balance posts one message.

#### BAL-045 3-day balance summary to Slack
- **What:** After each *scheduled* refresh, if 3 days have passed since the last summary (or none was ever sent), posts "*ProTech 3-day balance update*", the total vendor balance due (marked partial if needed), each distributor's balance or "unavailable — refresh failed", and the update time in Eastern time. Skips (and retries next refresh) if no distributor loaded.
- **Why:** "A missing state file is considered due, so the first successful scheduled refresh confirms the Slack connection immediately" (`api/lib/periodicBalanceReport.ts:89-93`).
- **Where:** `api/lib/periodicBalanceReport.ts:7-119`; `api/lib/scheduler.ts:28`.
- **Proof:** Server test with fake clock and fake Slack.

#### BAL-046 Slack channel setting
- **What:** Posts to `SLACK_CHANNEL` or `#account-balances`; accepts a name with or without `#`, or a channel id (C…/G…/D…).
- **Why:** Inferred.
- **Where:** `api/lib/slack.ts:4-50`.
- **Proof:** Unit test.

### Rocket Money sync

**Dropped (Ben, D-33):** Rocket Money is not built and will not be.

#### BAL-047 Push the vendor total to Rocket Money — Not built (D-33)
- **What:** After every full refresh, if a Rocket Money session is saved (or `ROCKETMONEY_EMAIL` is set), the snapshot is marked "syncing" and, in the background, a browser opens app.rocketmoney.com with the saved session, finds the manual account "ProTech Vendor Accounts" and updates its balance to the summed vendor total; if the account is missing it creates it as a manual **Loan** account. The dashboard polls every 5 s while syncing.
- **Why:** "so the debt appears automatically in the user's Rocket Money net-worth picture" (`api/scrapers/rocketmoney.ts:3-5`); Loan type "a liability — reflects debt correctly" (`:520`).
- **Where:** `api/lib/refreshService.ts:87-110,128-166`; `api/scrapers/rocketmoney.ts:333-721`; `web/pages/home.tsx:168-170`.
- **Proof:** Worker fixture test; server test of status transitions.

#### BAL-048 Rocket Money pushes never overlap; newest total wins — Not built (D-33)
- **What:** Only one push runs at a time; a total that arrives during a push is remembered (latest replaces older) and pushed right after.
- **Why:** "the newer total must land last" (`api/lib/refreshService.ts:119-123`); agent memory invariant 4.
- **Where:** `api/lib/refreshService.ts:124-166`.
- **Proof:** Server test with a slow fake push.

#### BAL-049 Connect Rocket Money by pasting a browser session — Not built (D-33)
- **What:** "Fix connection" opens a dialog that explains how to copy a session from a logged-in desktop browser (copyable devtools snippet, or Cookie-Editor JSON). `POST /api/rocketmoney/session` accepts 4 formats (Cookie-Editor JSON, Playwright storageState, `{cookies, localStorage}` snippet output, raw `document.cookie`), verifies it by opening the accounts page, saves the live session, and starts a push. Bad paste → 400; not logged in or site unreachable → 502 with a specific message. The session is never logged or echoed back.
- **Why:** "Rocket Money's bot detection rejects automated logins outright … repeated attempts risk flagging the account" (`api/scrapers/rocketmoney.ts:7-13`; agent memory `rocketmoney-session-auth.md`: "Never reintroduce scripted (email/password) login").
- **Where:** `api/routes/rocketmoney.ts:20-88`; `api/scrapers/rocketmoney.ts:105-322`; `web/components/RocketMoneySessionDialog.tsx:15-207`.
- **Proof:** Unit tests of `parseSessionInput` for all 4 formats; server test for 400/502.

#### BAL-050 Rocket Money session keeps itself alive — Not built (D-33)
- **What:** After each successful push the rotated session is saved. The session is deleted only when Rocket Money explicitly sends the browser to the login page, and only if no newer session was imported meanwhile; network or selector failures keep it.
- **Why:** Agent memory invariants 1–3 (`.agents/memory/rocketmoney-session-auth.md`); `api/lib/sessionStore.ts:14-18,143-165`.
- **Where:** `api/scrapers/rocketmoney.ts:250-259,617-721`; `api/lib/sessionStore.ts:150-165`.
- **Proof:** Server test: stale push cannot clear a newly imported session.

#### BAL-051 Rocket Money status badge — Not built (D-33)
- **What:** Under the header: "Syncing to Rocket Money…", "Rocket Money synced (account created) · N min ago", or "Rocket Money sync failed" (hover shows the error) with a "Fix connection" link.
- **Why:** "the most common cause is a missing/expired session, which the user can fix themselves" (`web/pages/home.tsx:84-85`).
- **Where:** `web/pages/home.tsx:57-105`.
- **Proof:** Browser test for each status.

### Platform

#### BAL-052 Health check
- **What:** `GET /api/healthz` returns `{status:"ok"}`; Replit uses it as the startup probe.
- **Why:** Deployment health check (`artifacts/api-server/.replit-artifact/artifact.toml`).
- **Where:** `api/routes/health.ts:6`.
- **Proof:** Server test.

#### BAL-053 No login, open API (current behavior)
- **What:** Every page and API route, including paying invoices and linking banks, is open to anyone who can reach the URL. CORS allows all origins.
- **Why:** "we don't have user auth" (`api/routes/plaid.ts:26`). ProTech OS will put this module behind login and roles (plan §2, §5); see audit A-BAL-01.
- **Where:** `api/app.ts:28` (`cors()`); `api/routes/index.ts`.
- **Proof:** Role test in ProTech OS (only allowed roles reach these routes).

## MCP tools (if any)

None. The app has no MCP endpoint or bot API.

## Open questions for Ben

1. **Which invoices should a payment run cover?** The dashboard pre-ticks only past-due invoices and has no amount ceiling. Notion (SnapAV Dealer Ordering page) says every payment run pays *all* open invoices due through the 15th of the following month, and to stop and alert Ben if the total is over $25,000. Keep the app's behavior, or adopt the SOP rule?
   **Ben, 2026-12-10 (D-33):** use the SOP rule. Pre-select every open invoice due through the 15th of next month; over $25,000 stop and Ben confirms.
2. **Snap One numbers:** is the $35,000 credit limit and Net 30 still right? Both are hardcoded.
   *Not answered: kept as they are ($35,000 line, Net 30), as named constants in `server/balances/config.ts`.*
3. **Snap One balance rule:** the balance stops at the first $0.00 invoice ("everything older is paid"). Is that always true (partial payments, out-of-order payments)? See A-BAL-07.
   *Phase 5 brief (D-33: "fix the app's bugs"): fixed. Every invoice page is read and every outstanding amount added (A-BAL-07).*
4. **Production data:** the published app keeps Plaid tokens, sessions and history on its own (non-durable) disk, which we cannot read. Is it acceptable that Ben re-links banks in Plaid and re-pastes the Rocket Money session in ProTech OS? There is no database to copy, so `SRC_BALANCES_DATABASE_URL` is not needed.
   *D-33: banks and Rocket Money are not built, so nothing to re-link now. Sessions and history start fresh; `SRC_BALANCES_DATABASE_URL` is not needed.*
5. **Who may pay invoices and link banks in ProTech OS?** Suggest Admin only.
   **Ben, 2026-12-10 (D-33):** Admin only (Balances manage). The other built-in roles have no access.
6. **Is the Rocket Money sync still used?** It depends on a pasted session that dies when the deployment restarts.
   **Ben, 2026-12-10 (D-33):** drop Rocket Money.
7. **Real payments:** agent memory says "Real payments run through this project's production deployment". Should paying from ProTech OS be switched on at go-live, or kept off (dry-run only) until Ben turns it on, like texts and emails (plan §1)?
   **Ben, 2026-12-10 (D-33):** off until Ben switches it on. Real submission needs `OUTBOUND_ENABLED=true` and `BALANCES_PAYMENTS_ENABLED=true`; otherwise only Validate (dry run).
8. **Plaid environment:** is production Plaid in use (`PLAID_ENV`), and do you want balances only (the app also requests `auth` and `transactions`)?
   **Ben, 2026-12-10 (D-33):** Plaid is not built now.

## ProTech OS status

Rebuilt to work (D-33), not ported bug for bug: the screens, the numbers and the workflow are the app's; the
distributor readers and everything around them are new. Built as a native module. Where it lives:
- Server: `server/balances/` — `routes.ts` (`/api/balances/...`), `runner.ts` (one reader run for one site),
  `readers/snapav.ts`, `readers/snapone.ts`, `readers/origin.ts`, `pay/snapav.ts`, `pay/origin.ts`, `payments.ts`,
  `browser.ts` (the headless browser), `parse.ts` (page text → numbers), `store.ts` (database side), `notify.ts`,
  `jobs.ts`, `config.ts`, `errors.ts`. Shared: `shared/balances/money.ts` (the one money parser), `types.ts`, `sop.ts`.
- Data: `shared/schema/balances.ts`, Postgres schema `balances` (tables `sites`, `runs`, `payments`,
  `balance_history`, `state`); migration `migrations/0019_balances.sql`. The app had no tables (everything was in
  files on its disk), so there is nothing to copy in Phase 6.
- Pages: `client/src/pages/balances/` — `home.tsx` (`/balances`), `invoices.tsx` (`/balances/invoices/:siteId`),
  `PayInvoicesDialog.tsx`.
- Test fakes: `tests/fake-portals/index.ts` — local copies of the three sites' structure (selectors, text, redirects,
  the Snap One "Show next 10" list, the Origin payment wizard with credit memos) and their failure variants.

**How it runs on Vercel.** Each site is its own ProTech OS job — `balances-snapav`, `balances-snapone`,
`balances-origin` — woken every 15 minutes (staggered, `vercel.json`). A job returns at once unless its site is due:
its 3-hour slot (± up to 10 minutes) has come, Refresh All queued it, or a retry is owed. One site per run keeps each
run well inside the 300-second limit (a run is cut at 240 s). The browser is **puppeteer-core** with Chromium from
**@sparticuz/chromium** on Vercel — the same pair Sign's Word → PDF already ships and runs in this function, so no
new dependency and no new packaging risk; locally and in tests it uses Playwright's Chromium. Both packages load only
when a run starts (`server/balances/browser.ts`), and `scripts/vercel-trace-check.mjs` now also checks they ship.
Against the local fake sites a run takes about 10.5 s (Snap AV), 11.3 s (Snap One) and 14.8 s (Origin) with the full
human-like pauses and a fresh login; with a saved login it is shorter.

**Access.** Admin only by default (`shared/modules.ts`; every other built-in role is `none`). If an admin gives a role
more: view = dashboard and invoices; edit = Refresh All; manage = Run now, run history and diagnostics, Pay/Validate.

**Partner Store Gmail ledger.** Open Account Balances → Snap One Partner Store → Order confirmations.
The daily scan uses the company Gmail connection in Package Track. It searches the last 90 days for Partner Store documents
and records new mail as structured entries in `balances.state`. It keeps earlier records even after a message ages out.
Order confirmations from the branch and the web store merge by sales order number. They do not increase the balance.
The estimate starts with the latest statement, adds later invoices and deducts credits and verified payments.
A scheduled payment alone changes nothing. Check any unreadable receipt or discrepancy against the vendor portal.

**Refresh ledger** and **Refresh all** recalculate from stored entries. **Sync Gmail** is an admin-only immediate scan.
The existing `balances-snapone` job checks for work each quarter hour. The first run imports immediately.
Subsequent runs scan once per New York calendar day starting at 12:07 UTC. A failed scan retains the last good data
and displays a warning. The production `PARTNER_STORE_GMAIL_DAILY=true` switch enables only this read-only job.
Integration Health can pause it. No Partner Store credentials, browser or external spreadsheet are used.

**Snap AV and Origin logins.** Signed-in administrators can open **Settings → Finance → Vendor Credentials**.
Enter both fields for a vendor and select **Save credentials**, then **Test connection**. The test signs in
fresh and refreshes the balance. It counts toward daily login limits and never submits a payment.
The API returns configuration status only. ProTech OS encrypts both fields with `DATA_ENCRYPTION_KEY`
in `balances.state`. Changing or removing a login clears cached invoices, cards and browser sessions.
If a saved login is unreadable, restore the key or replace the login. Removing a saved login restores any
Vercel fallback pair (`SNAPAV_USERNAME`/`SNAPAV_PASSWORD` or
`ORIGIN_USERNAME`/`ORIGIN_PASSWORD`). Each deployment environment has its own database.

**Payments.** Real payments require both `OUTBOUND_ENABLED=true` and `BALANCES_PAYMENTS_ENABLED=true`.
Tests point the readers at the fake sites with `BALANCES_TEST_PORTALS_URL`, which only works when `NODE_ENV=test`.

### Changed to make it work (D-33) and to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| Hosting, state (A-BAL-03, A-BAL-04, A-BAL-20) | No long-running process, timers, memory or disk: Vercel crons call the three site jobs; every piece of state is in the `balances` schema. A database lease per site means two runs (or a run and a payment) never overlap, across instances. |
| BAL-001 total | Sites whose latest refresh failed still count with their last good numbers; the label says "(includes last good numbers — see card errors)". "(partial — see card errors)" means a site has never loaded and a card has an error. Without any error the label says "(partial — some accounts not checked yet)", and with nothing loaded yet the total reads "No accounts checked yet" (D-41). "N of M accounts loaded" counts sites whose latest refresh worked. |
| Heading (D-41) | "Account Balances" (renamed from "ProTech Account Dashboard", D-41). |
| Sites never checked (D-41) | A site that has never been read shows "Not checked yet" with a hint (Run now for manage, Refresh All for edit) instead of loading bars that never finish; the bars show only while a site is queued or running. |
| BAL-002 cards (A-BAL-09) | A failed site keeps its last good numbers on the card, dimmed, under a reason box and "Showing the last good numbers, from …". Per-site progress ("Reading…", "Waiting…", "Paying…"). People with manage get **Run now** and the last run's diagnostic: who started it, saved login or logged in, the step reached, the page path, the missing element, and a private screenshot for "page changed" and "verification needed". |
| Reasons (new, D-33) | Every failure is one of: Not configured (login settings missing), Login refused, Verification code needed, Page changed, Site unavailable or timed out, plus "Paused: daily login limit reached" (the lock-out protection). Each has a one-line "what to do". BAL-014 directs admins to Vendor Credentials. |
| BAL-004 Refresh All, BAL-007 | Refresh All queues the three sites and the page starts each site's run separately and polls; the numbers stay on screen. A queued site no open page picks up is run by its job. Duplicate starts are refused by the lease ("already being read"). |
| BAL-005, BAL-006 | `GET /api/balances` is `no-store`; the snapshot is the database, so a restart never blanks it. |
| BAL-008, BAL-009 | Every 3 hours ± 10 minutes, then up to 2 retries in the slot, at least 10 minutes apart (cron granularity instead of 90/180 s), only for "page changed" and "site unavailable". No retry after a refused login or a verification page. |
| BAL-010, BAL-011, BAL-013 | Same disguise: Chrome user agent matching the real engine version (with client hints), 1366×900, en-US, New York, `navigator.webdriver` hidden and the stealth plugin's main patches applied directly (playwright-extra isn't used), images/video skipped except on Origin. Pages are waited for by element, text or network idle instead of fixed sleeps. Browser lookup: `@sparticuz/chromium` on Vercel, `CHROMIUM_PATH`/`PW_CHROMIUM_PATH` or Playwright's Chromium elsewhere. |
| BAL-012, A-BAL-02, A-BAL-05 | Saved logins (cookies and local storage) are sealed with `DATA_ENCRYPTION_KEY` in `balances.sites`. A failure no longer deletes them; only a refused login or a verification page does, and only if no newer session was saved (version check). A session that expires part-way through is replaced by one fresh login in the same run. Without `DATA_ENCRYPTION_KEY` the module runs without saving logins and the page says so. |
| Lock-out protection (new, D-33) | Per site per New York day: at most 3 logins that did not end logged in and 8 logins in all. Over that, no form is submitted; automatic runs pause until midnight. A refused login pauses automatic runs until Run now or new credentials; a verification page pauses them until Run now. Ben is notified (once a day per site and reason). |
| BAL-015 Snap AV login (A-BAL-23) | Logs in through the home page's header **Log In** menu, per the Notion SOP; `/shop/LogonForm` is never filled (the fake site rejects it, as the SOP says the real one does). Saved login: the balance page is opened first. |
| BAL-016 – BAL-018, BAL-024 – BAL-028 (A-BAL-10, A-BAL-11) | Same selectors and text patterns; all money goes through one integer-cents parser that reads "$1234.56", "($12.00)", "-$50" correctly, and is stored and sent as cents. |
| BAL-020 Snap One balance (A-BAL-07) | Every page of the invoice list is read (up to 20 "Show next" clicks) and every outstanding amount is added; the app stopped at the first $0.00 invoice and missed older unpaid ones. If the list never appears (and the page doesn't say there are none), the run fails as "page changed" instead of reporting $0.00. |
| BAL-034, BAL-035 | Same page; when the latest refresh failed the last good list is shown under a note. "Pay invoices" shows for manage only. |
| BAL-036 Pay dialog (SOP, D-33) | Pre-selects every open invoice due through the 15th of next month (the app pre-ticked past-due only). Over $25,000 selected, a red stop panel: "Ben must confirm this payment run" and a "Ben confirms paying $X" tick; the server refuses without it. Invoices with an unconfirmed payment can't be ticked. |
| Paying off (D-33, plan §1) | Real submission only with `OUTBOUND_ENABLED=true` and `BALANCES_PAYMENTS_ENABLED=true`. Otherwise the dialog says "Paying is switched off" and only Validate runs; the server refuses a live request (403), and the driver re-checks both switches immediately before the submit click. `?dryRun=true` still forces Validate. |
| A-BAL-06 payments | A per-site lease and a database guard protect each live attempt. Refreshing never lifts a payment hold. Treat a duplicate warning or unclear submission as unresolved until the vendor and card activity have been reconciled. |
| BAL-042, A-BAL-17 | CVV is used once: removed from the request body after reading, never stored, logged, audited or put in a message. Post-submit logging is booleans only (no page text). Comments and test data carry no real card numbers or P.O. names. |
| A-BAL-12, A-BAL-14, A-BAL-24 | Shared driver helpers (`pay/common.ts`); Origin's header comment fixed (credit memos stay ticked) with a test; ids from requests are escaped in selectors for both drivers. |
| BAL-044 – BAL-046 (D-16) | Slack is replaced by ProTech OS notifications to people with Balances manage: the balance-change message (same wording, one per site run) and the 3-day summary (`balances-summary` job, daily check). The summary lists a failed site's last good number. Nothing else goes out. |
| BAL-052 | Replaced by ProTech OS `/api/health`. |
| BAL-053, A-BAL-01 | ProTech OS login and roles on every route; same-origin only. |
| BAL-029 – BAL-033, BAL-047 – BAL-051 | **Not built (D-33):** banks (Plaid) and Rocket Money. No code for either. |

### Audit items (A-BAL)

| Item | Done |
| --- | --- |
| A-BAL-01 | Login + role checks on every route (Admin only by default). |
| A-BAL-02 | Sessions sealed with AES-256-GCM (`server/lib/seal.ts`); Plaid tokens not built. |
| A-BAL-03, A-BAL-04 | Vercel jobs + Postgres state + DB leases; no disk. |
| A-BAL-05 | Sessions kept on failures; cleared only on refused login / verification, version-checked. |
| A-BAL-06 | Lease shared with the reader, idempotency key and running-payment guard, payments log, re-pay block after unclear results. |
| A-BAL-07 | Every invoice page read; every outstanding amount summed. |
| A-BAL-08 | Moot: Rocket Money not built. |
| A-BAL-09 | Last good numbers kept and shown with the failure. |
| A-BAL-10, A-BAL-11 | One integer-cents parser (`shared/balances/money.ts`) with tests. |
| A-BAL-12 | Shared helpers for the drivers. |
| A-BAL-13 | Dead code not carried over (no `lib/db`, `findFirstVisible`, `cookie-parser`, mockup sandbox, unused invoice statuses). |
| A-BAL-14 | Comment fixed; test proves memos stay ticked. |
| A-BAL-15, A-BAL-18, A-BAL-19 | Moot: Plaid not built. |
| A-BAL-16 | Kept as the app does (credit memos read through the wizard each run, never submitted). |
| A-BAL-17 | No page text logged; no real card or P.O. data in code or tests. |
| A-BAL-20, A-BAL-21 | Moot: database state; one browser job per site, Rocket Money not built. |
| A-BAL-22 | Moot: Rocket Money not built (its guessing selectors are gone with it). |
| A-BAL-23 | Snap AV header login per the SOP. |
| A-BAL-24 | Selector values escaped in both drivers. |

### Feature → test map

Server tests: `tests/server/balances-readers.test.ts` ("readers": real headless Chromium against the fake sites) and
`tests/server/balances.test.ts` ("server"). Browser tests: `tests/e2e/balances.spec.ts` ("browser", desktop and
phone; the e2e server's readers read the same fake sites). Every feature has a passing test or is listed as not built.

| Feature | Test |
| --- | --- |
| BAL-001 Total vendor balance due | browser: dashboard: Refresh All reads the three sites… (total, "(all accounts)", "3 of 3"); a failing site keeps its last good numbers… ("includes last good numbers", "2 of 3", "1 of 3") |
| BAL-002 Distributor cards | browser: dashboard…; a failing site keeps its last good numbers… (reason box, stale note, diagnostic) |
| BAL-003 Credit memos on the card | browser: dashboard… (Credit Memos (3), "Applied before your card is charged.") |
| BAL-004 Refresh All | server: Refresh All queues the three sites; each queued site runs once…; browser: dashboard: Refresh All… |
| BAL-005 Never HTTP-cached | server: GET /api/balances: three sites, never HTTP-cached |
| BAL-006 Survives a restart | server: Refresh All… (state read back from the database by a new request); readers: every test reads results from `balances.sites` |
| BAL-007 One browser job at a time | readers: two runs at once: one reads, the other is told it is busy; a run waits for the lease…; server: one payment at a time per site… |
| BAL-008 Every 3 hours with jitter | server: a site job runs only when due… (slot 2 h 50 – 3 h 10); one job per site plus the summary, each with a matching Vercel cron |
| BAL-009 Retries in the slot | readers: page changed: … retried later in the slot (10 min, at most 2) |
| BAL-010 Disguised browser | readers: all runs (`server/balances/browser.ts`: user agent, viewport, locale, time zone, webdriver hidden) |
| BAL-011 Skip images (not Origin) | readers: Snap AV… (no image request reached the site); Origin… (its images load) |
| BAL-012 Reuse saved logins | readers: a failure keeps the saved login… (no new login when back up, `usedSavedSession`); Snap AV run seals the session |
| BAL-013 Find a working Chromium | readers (local Chromium); `node scripts/vercel-trace-check.mjs` (packages ship for Vercel) |
| BAL-014 Missing login settings | readers: not configured: no browser, card says which settings are missing |
| BAL-015 Snap AV login | readers: Snap AV: header login (never /shop/LogonForm)…; login refused…; verification code needed… |
| BAL-016 Snap AV balance | readers: Snap AV…; server: Snap AV grid by position after "Available Limit" |
| BAL-017 Snap AV invoices | readers: Snap AV… (rows, P.O. names, credit memo skipped); server: rows anchored at the start |
| BAL-018 Snap AV saved cards | readers: Snap AV… (VISA/MC, option values) |
| BAL-019 Snap One login, My invoices link | readers: Snap One: My invoices link… (the fake shows a bot check if opened directly); session expires mid-run… |
| BAL-020 Snap One balance (A-BAL-07) | readers: Snap One… every page, every outstanding amount; server: Snap One: every outstanding amount… |
| BAL-021 $35,000 limit | readers: Snap One… (limit and available credit) |
| BAL-022 Net 30 due dates | server: Snap One… Net 30 due dates in UTC |
| BAL-023 Origin login | readers: Origin…; a failure keeps the saved login… (warm path); verification (captcha) |
| BAL-024 Origin balance | readers: Origin… ("Available Items" doesn't confuse it); server: Origin labels… |
| BAL-025 Origin invoices | readers: Origin… (dates read without time-zone shifts); server: loose dates |
| BAL-026 Origin saved cards | readers: Origin… (card shown twice is deduped, default first) |
| BAL-027 Origin credit memos | readers: Origin… credit memos without submitting (wizard opened once, no submissions) |
| BAL-028 Money normalization | server: parses every format the sites use, in cents |
| BAL-029 – BAL-033 Banks | Not built (D-33) |
| BAL-034 Open-invoices page | browser: invoices page: sorted by due date, past due marked, totals (table on desktop, cards and sort pills on phone) |
| BAL-035 Error and empty states | browser: invoices page… ("Account not found"); a failing site keeps its last good numbers… (the invoices page says the refresh failed and still lists the last good invoices) |
| BAL-036 Pay dialog | browser: pay dialog: paying is off, SOP pre-selection, Validate…; pay dialog: over $25,000 stops until Ben confirms; server: over $25,000 selected…; SOP pre-selection unit test |
| BAL-037 Credit-only Origin payment | server: Origin credit-only…; browser: pay dialog: Origin credit covers the invoice… |
| BAL-038 Dry run | server: Validate (dry run) walks the whole flow and never submits; browser: Validate… (no submissions at the fake site) |
| BAL-039 Pay Snap AV | server: with both switches on: pays Snap AV…; "already processed" banner…; an unclear result blocks re-paying… |
| BAL-040 Pay Origin | server: Origin: credits first, then the card…; stops before the CVV when the site ignores the chosen card |
| BAL-041 Result in the dialog | browser: Validate… (success text), Origin credit… (credit text); server: result statuses (ok, error, ambiguous) |
| BAL-042 CVV never stored or logged | server: with both switches on… (no CVV in payments, audit log or any log line); the CVV column never exists |
| BAL-043 Human-like timing | readers: full-timing run (`BALANCES_REAL_TIMING=1`: 10–15 s per site); drivers pause and type the CVV slowly (`pay/*.ts`) |
| BAL-044 Balance change notification | readers: first value is recorded silently; a change notifies the Balances managers |
| BAL-045 3-day summary | server: sends when due, with last good numbers for a failed site, then waits 3 days; buildSummary… |
| BAL-046 Slack channel | Replaced by ProTech OS notifications (D-16) |
| BAL-047 – BAL-051 Rocket Money | Not built (D-33, dropped) |
| BAL-052 Health check | Replaced by `/api/health` (platform tests) |
| BAL-053 Login and roles | server: built-in roles other than Admin cannot open the module; view sees, edit refreshes, only manage…; browser: only Admin opens Account Balances |
| D-33 reasons | readers: not configured; login refused; verification code needed; page changed; site unavailable; server: Run now returns the run with its diagnostic… screenshot |
| D-33 login cap | readers: at most 3 logins a day that did not succeed…; successful logins count too, up to 8 a day |
| D-33 payments off | server: a real payment is impossible with either switch off; the driver's last gate re-checks the switches |
| D-33 test-only base URL | server: the readers only go to the fake portals in a test run |


## Monthly checkout in ProTech OS

Open **Account Balances → Monthly payment run**. The page reports the actual schedule controls for the two balance readers and the proposal, and whether checkout is in validation mode. A deployment alone does not enable them.

- When enabled, the existing staggered balance jobs check Snap AV and Origin before the 16th proposal at 12:13 UTC. The proposal covers open invoices due through the following 15th. The cycle rolls over at midnight in New York on the 16th. Repeated scheduled calls reuse the proposal.
- Choose **Snap AV only** or **Origin Acoustics only** to leave a separately handled vendor out of a replacement proposal. Partner Store is always excluded. **Refresh and propose** reads just the selected accounts. **Use latest balances** uses existing readings. Stale, incomplete or inconsistent readings place the affected vendor on hold.
- The proposed card is based on each vendor’s net charge after credits. Verify the saved card ending 4640 below $5,000 or 0003 at $5,000 and above. A credit-only checkout needs no card. Check the portal for any credit the app cannot reconcile. A combined amount above $25,000 holds the entire proposal for manual review.
- Approval alone never pays. Review each vendor separately within four hours. Confirm no other processor has submitted a payment for those invoices. Enter any required verification code only at checkout. Never put a security code in chat, configuration, logs or the database.
- The server verifies the approved invoice set, selected saved card and expected amounts again before submission. If a submission is unclear, check the vendor payment number, invoice status and card activity. Do not retry based only on an open invoice. There is no automatic retry or automatic release of a payment hold.
