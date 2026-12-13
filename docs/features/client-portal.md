# Client portal: sending proposals and change orders, accept, sign and pay — feature list

New in ProTech OS (Ben, Dec 13: "send out proposals, have a client look at it, accept it, sign it, make a payment … change orders the same: accept, sign, pay"). Builds on Share with the client and Accept and sign via ProTech Sign (FLD-116..119, [proposals-dtools-replacement.md](proposals-dtools-replacement.md)), the deposit block (FLD-127), lifecycle change orders (LIF-040..049, [lifecycle.md](lifecycle.md)) and change orders as small proposals (FLD-123). Payments themselves are the payments build's (P1): this build calls its contract `issueInvoice` / `invoicePayUrl` (`server/money/invoices-api.ts`) and listens to its money events (`server/money/events.ts`).

Status: built. `S` = server test `tests/server/client-portal.test.ts`; `B` = browser test `tests/e2e/client-portal.spec.ts` (desktop and phone).

**Nothing reaches a client unless its switch is on.** Email needs the Client portal email switch (Admin → Integrations, off by default) **and** `OUTBOUND_ENABLED=true` **and** `RESEND_API_KEY` **and** a send-from address; texts need the Client portal text switch and go through Auto SMS (its opt-outs, its own switch and send mode, ClickSend held while `OUTBOUND_ENABLED` is off). Anything that would have gone out is recorded as **held** with the reason and shown that way. **Copy link** always works.

## The flow

1. **Send to client** (proposal's Pricing & client tab): pick the customer's or a contact's email and mobile, edit the message (Ben's words, `{firstName}`, `{title}`), Send — or Copy link instead. It presents the proposal like Share does, makes the proposal's job (stage Proposal) and the job's portal link.
2. The client opens **`/portal/<token>/proposals/<id>`** on their phone: cover, overview and scope, what's included by area with pictures, **their options** (optional items on/off, one of each group of alternates, the service plan) with the total and payment schedule updating, terms, valid through.
3. **Accept and sign** on the same page: their name, a drawn or typed signature (ProTech Sign's own signature pad), consent; the signature goes to ProTech Sign (name, date, IP, audit chain, signed PDF + certificate). If they changed options, a new presented copy with exactly their choices is signed, so the accepted snapshot is what they accepted and the contract follows.
4. Acceptance runs the existing hand-off (job, equipment list, milestones: FLD-119..121), then the **deposit invoice** (the first milestone) is issued through `issueInvoice` and **Pay the deposit** takes them to the payments build's pay page. They can also pay later from their portal.
5. **Change orders the same way**: on the job's Change orders tab, **Send to client** (Ben may "Approve and send" a draft; project managers send approved ones). The client sees what changes, the price difference and the new contract total, accepts and signs (or declines with a reason), then pays the `change_order` invoice. An accepted change order is accepted and applied on the job's ProTech OS proposal project (FLD-123: BOM and contract), and the job's price follows.
6. **`/portal/<token>`** — one link per job the client keeps: proposals, change orders, invoices with Pay buttons, payments made, signed documents.
7. Ben is notified (admins + whoever sent it) when the client first opens, signs, declines and pays; each step is on the customer's timeline.

## Screens

| Where | File | What |
| --- | --- | --- |
| Proposal → Pricing & client → **Send to client** | `client/src/pages/proposals/components/protech/SendToClientCard.tsx`, `client/src/components/client-portal/send-to-client.tsx` | Status (sent, opened, views, accepted, paid for money users, reminders, held sends with the reason), Send / Send again, Copy link. |
| Job → Change orders → each card | `client/src/pages/crm/change-order-client.tsx` | Approve and send / Send to client, client status, decline reason. |
| Admin → Integrations → **Client portal** | `client/src/pages/admin/client-portal-card.tsx` | Email and text switches, send-from, reply-to, remind after N days, default messages. |
| `/portal/<token>` (public) | `client/src/pages/portal/PortalHome.tsx` | Balance due, proposals, change orders, invoices (Pay), payments, signed documents. |
| `/portal/<token>/proposals/<id>` | `ProposalPage.tsx`, `AcceptAndSign.tsx` | Client proposal page, options, sticky Accept bar, inline signing, deposit. |
| `/portal/<token>/change-orders/<id>` | `ChangeOrderPage.tsx` | Change order, new contract total, sign or decline, pay. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| CLP-001 | Settings (admins, audited): email and text switches (off), send-from address and name, reply-to, remind after N days (off) and at most N reminders (2), default proposal and change-order messages. | Hard rule: nothing goes out until switched on | `server/proposals/portal/settings.ts`, `PUT /api/client-portal/settings` | S "sends the email only with the switch on…", B |
| CLP-010 | **Send to client** for a proposal: presents and shares it (FLD-116 rules still block), makes its job and portal, emails / texts the link with the message. Proposals edit, signed-in people only. | D-Tools-like sending | `sendProposal`, `POST /api/client-portal/proposals/:id/send` | S, B |
| CLP-011 | Email: from the send-from address, a short HTML note in Ben's words with a "View your proposal" button; idempotency key per send. Held (with the reason) unless switch + `OUTBOUND_ENABLED` + key + address. | Hard rule | `server/proposals/portal/outbound.ts` `sendEmail` | S "holds email…", "sends the email only…" |
| CLP-012 | Text through Auto SMS: opt-outs, Auto SMS switch and send mode (dry run → held, manual approval → queued), ClickSend held while sending is off. | Auto SMS is the one texting path | `sendText` | S "holds email and texts…" |
| CLP-013 | **Copy link** always works (recorded as "copied", nothing sent). | "Copy link always works" | `mode: 'link'` | S, B |
| CLP-014 | Every send is recorded (sent / held / queued / failed / skipped / copied) and shown on the proposal and job; the timeline says "sent" or "ready to send (held)". | Show "held" clearly | `client_sends`, `SendStatusLine` | S, B |
| CLP-015 | Reminders: off by default; with N days set, a document not accepted gets a reminder N days after the last send, up to the maximum, same people and channels, held like any send. Daily job `client-portal-reminders`. | "remind after N days" | `server/proposals/portal/reminders.ts`, `jobs.ts` | S "reminders…" |
| CLP-020 | Client proposal page: cover, overview, scope, what's included by area (pictures, maker and model, system), services, payment schedule, terms, valid through, sticky total and Accept bar on phones. | D-Tools client portal | `ProposalPage.tsx` | B |
| CLP-021 | Options: optional items on/off, alternates (one per group, or none), service plan (or none). The total and schedule re-price on the server as they tick (rule lines PM / mobilization / invisible labor re-priced). Keys are positions (`o3`, `p1`): no internal ids reach the client. | "optional items … total updating" | `shared/proposals/client-choices.ts`, `repriceRuleLines`, `POST …/price` | S "prices the client's ticks…", B |
| CLP-022 | Changed choices become a new presented copy of the same proposal (reopen → save → present → share); the old copy shows "replaced" and points to the new one. | Accepted snapshot = what they accepted | `applyClientChoices` | S |
| CLP-023 | Contract follows: the accepted copy's total is the project contract, the job and the milestones. | Same | existing hand-off (FLD-119..121) | S |
| CLP-024 | Accept and sign inline: name, drawn or typed signature (Sign's pad), consent; posted to ProTech Sign's signing endpoint (audit with IP, signed PDF, certificate). Signer name is the name the client typed. | Reuse ProTech Sign | `AcceptAndSign.tsx`, `requestSignature(..., { signerName })` | S, B |
| CLP-025 | After signing (e-signature only): the deposit invoice is issued once — the job's first invoicing milestone, source key `milestone:<invoice_milestones.id>`, kind `deposit`. | "Pay the deposit right away" | `ensureDepositInvoice`, `onProposalAccepted` | S |
| CLP-026 | **Pay the deposit** → the invoice's pay link (P1's pay page). If invoicing is not available, the page says so and shows the deposit instructions. | Same; never a dead end | `POST …/deposit` | S, B |
| CLP-027 | Thank-you email after signing with the portal link (held like any email). | Client can pay later from the email | `thankYou` | S (held path) |
| CLP-028 | Read-only once accepted, expired, replaced or being updated (with the reason). | FLD-117 states | `sharedProposalDetail` | S, B |
| CLP-030 | Opens: each client open counts; the first open notifies Ben and goes on the timeline; opens by signed-in ProTech OS people are not counted. | "opened (first view) / viewed count" | `recordView` | S "counts the client's opens…" |
| CLP-031 | Status for staff: sent, opened, views, accepted (by whom), declined (reason), reminders; **paid** only for admins and Account Balances users. | D-39 / MNY-002 money visibility | `GET /api/client-portal/proposals/:id`, `statusFor` | S |
| CLP-032 | Ben notified (admins + sender, once per step): opened, signed, declined, paid. | "notified at each step" | `notifyStep` | S |
| CLP-033 | Customer timeline: put on the portal, sent / held, opened, options chosen, accepted, reminder, declined, paid. | "everything on the customer timeline" | `timeline()` | S |
| CLP-040 | One portal link per job (`/portal/<43-char token>`), sealed so Copy link always shows it; a new link (admins, project managers) stops the old one. | "one link the client can keep" | `server/proposals/portal/tokens.ts`, `POST /api/client-portal/jobs/:id/new-link` | S |
| CLP-041 | Public, no login, `no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, robots meta on the page, 120 requests a minute per address. | Security | `publicPortalRoutes` | S "is per job, unguessable…" |
| CLP-042 | A portal only opens its own job's proposals, change orders, invoices, signed documents and images (404 otherwise). | Security | `documentForPublication`, `documentForChangeOrder`, `portalAsset` | S |
| CLP-043 | Invoices with Pay buttons (`invoicePayUrl`) and balance due, from the money events (P1). | Portal | `money-mirror.ts`, `PortalHome.tsx` | S |
| CLP-044 | Payments made (date, method, invoice). | Portal | same | S |
| CLP-045 | Signed documents: the signed PDFs (integrity-checked) of this job's proposals and change orders. | "signed documents" | `signedPdf` | S, B |
| CLP-046 | Proposal pictures uploaded in Proposals (login-only `/api/assets`) are served through the portal when one of its proposals shows them. | "line items with images" | `portalAsset` | S |
| CLP-050 | **Send to client** for a change order: Ben may send a draft or waiting one ("Approve and send", recorded as his approval, inbox item settled); project managers send approved ones; the change order becomes "Sent to client". | One decision maker (LIF-045) | `sendChangeOrder` | S, B |
| CLP-051 | Client change-order page: lines (what changes), this change order, contract before, new contract total. | "price difference, new contract total" | `portalChangeOrder` | S, B |
| CLP-052 | Accept and sign: a Sign document from the change-order PDF with an acceptance page (signature, name, date boxes). | Reuse ProTech Sign | `acceptChangeOrder`, `changeOrderSignPdf` | S, B |
| CLP-053 | Decline with a reason: voids a waiting signing document, Ben told, timeline. Sending again re-opens it. | "Decline with a reason" | `declineChangeOrder` | S, B |
| CLP-054 | Accepted: the total the client saw is kept; on a job made from a ProTech OS proposal the change-order proposal (FLD-123) is made, accepted and applied (project BOM and contract), and the job's price becomes the new contract. | "flows into the job's equipment/contract" | `finalizeChangeOrder`, `applyToContract` | S "…flows into the ProTech OS proposal project" |
| CLP-055 | Change-order invoice issued once (kind `change_order`, source key `change-order:<id>`) when the total is above zero; **Pay** → its pay link. | "accept, sign, pay" | `ensureChangeOrderInvoice`, `POST …/pay` | S, B |
| CLP-056 | Contract before = the accepted proposal's total as accepted (else the job's price) + change orders already accepted on the portal. | Correct running contract | `contractBefore` | S |
| CLP-057 | Sign's completion hook and every page load finish the acceptance, so nothing is lost if one run fails. | Robustness | `syncChangeOrderSignature`, `onSignDocumentFinished` | S |
| CLP-058 | Job page: the client's status on each change order (sent, opened, accepted by, declined with the reason, paid). | Visibility | `change-order-client.tsx` | B |

## Interfaces

| What | Where | Notes |
| --- | --- | --- |
| `issueInvoice`, `invoicePayUrl` | `server/money/invoices-api.ts` | A stub that throws "Invoicing is not built yet" is committed here; the payments build's real file replaces it. Source keys used: `milestone:<invoice_milestones.id>` (deposit; the payments build's milestone invoicing should use the same key so the deposit is one invoice), `change-order:<change order id>`. `autoSend: false` (the portal shows them). |
| `onInvoiceIssued`, `onPaymentRecorded`, `onPaymentChanged` | `server/money/events.ts` | Mirrored into `core.client_portal_invoices` / `client_portal_payments`; a succeeded payment on a deposit or change-order invoice marks the document paid. |
| `requestSignature(db, req, customerId, publicationId, { signerName })` | `server/proposals/os/client-link.ts` | New optional signer name. `shareProposal(..., { customerLink: false })` presents and shares without making a `/c/` customer link. |
| `repriceRuleLines(content, rules)` | `shared/proposals/pricing-rules.ts` | Re-prices existing rule lines in place. |

## Data (migration `0034_client_portal.sql`, `core` schema)

`client_portal_settings`, `client_portals` (hash + sealed token per job), `client_documents` (one per proposal version or change order: sent / opened / views / reminders / signed / accepted / declined / invoice / paid), `client_sends`, `client_portal_invoices`, `client_portal_payments`.

## Decisions made for Ben

- **Per-job link.** Sending a proposal makes its job at the Proposal stage (as "Design racks" does) so the client has one link from proposal to final invoice. The older `/c/<token>` customer page keeps working.
- **Choices make a new copy.** If the client changes options or the plan, the proposal is presented again with their choices (same proposal number and version, a new fixed copy) and that copy is signed. Ben sees the client's choices on the proposal itself.
- **Service plan choice** is recorded on the accepted proposal; billing the plan stays with the service desk (it is not part of the total).
- **Ben approves change orders.** Ben's "Approve and send to client" is his approval; project managers can send only approved ones.
- **Change orders on D-Tools jobs** are accepted, signed and invoiced, but there is no ProTech OS proposal project to apply them to, so no change-order proposal is made; the job's price is not changed (D-Tools owns it).
- **The deposit is issued right after signing** (not through the send-for-approval step), because the client pays it right away on the page.
- **Opens by signed-in ProTech OS people do not count** as client views.

## Before going live

1. Admin → Integrations → **Client portal**: set the **send-from address** (a sender verified in Resend), switch **Email to clients** on (and **Texts to clients** if wanted), and set **Remind after** if wanted.
2. Vercel settings: `RESEND_API_KEY`, `OUTBOUND_ENABLED=true`, `APP_URL` (the links in emails), `DATA_ENCRYPTION_KEY` (already needed by Sign). Texts also need Auto SMS's ClickSend keys and its switch and send mode.
3. The payments build (P1) merged, so Pay buttons go to its pay page (until then the pages show the deposit instructions).
4. Cron `/api/jobs/client-portal-reminders` is in `vercel.json` (does nothing while reminders are off).
