# Client portal: sending proposals and change orders, accept, sign and pay — feature list

New in ProTech OS (Ben, Dec 13: "send out proposals, have a client look at it, accept it, sign it, make a payment … change orders the same: accept, sign, pay"). Builds on Share with the client and Accept and sign via ProTech Sign (FLD-116..119, [proposals-dtools-replacement.md](proposals-dtools-replacement.md)), the deposit block (FLD-127), lifecycle change orders (LIF-040..049, [lifecycle.md](lifecycle.md)) and change orders as small proposals (FLD-123). Payments themselves are the payments build's (P1): this build calls its contract `issueInvoice` / `invoicePayUrl` (`server/money/invoices-api.ts`) and listens to its money events (`server/money/events.ts`).

Status: built. `S` = server test `tests/server/client-portal.test.ts`; `B` = browser test `tests/e2e/client-portal.spec.ts` (desktop and phone).

**Nothing reaches a client unless its switch is on.** Email needs the Client portal email switch (Admin → Integrations, off by default) **and** `OUTBOUND_ENABLED=true` **and** `RESEND_API_KEY` **and** a send-from address; texts need the Client portal text switch and go through Auto SMS (its opt-outs, its own switch and send mode, ClickSend held while `OUTBOUND_ENABLED` is off). Anything that would have gone out is recorded as **held** with the reason and shown that way. **Copy link** is available to the authorized sender even when messaging is off.

## Who can share a document

Editors can prepare pricing, preserve private snapshots and preview a proposal. Ben signs in to release a sales proposal, replace its client link, record an offline decision or send a follow-up. The owner check also applies when a general customer or job link opens a pending proposal. The existing change-order approval rules still apply. Only a signed-in, authorized manager can share an approved change.

For Grok and Codex, `sign_get_document` reports `portalManaged`. In that case, Sign keeps the evidence and the original client page controls signing. Independent invitations, reminders, new signing links and copies are blocked, including a queued retry or a replaced document. Regular Sign files and separate templates keep their own workflow. No agent token can release a proposal or a change. See `tests/server/proposal-release.test.ts`.

## Checking a previous send

In **Send to client**, choose a recipient. When an earlier attempt is unresolved, the Send button stays disabled. **Check delivery** checks the saved email provider reference or the matching Auto SMS record. It cannot send a message. A missing reference, an unavailable provider or an edited queued text leaves the hold in place. A copied link or an old timestamp never clears it.

Once the provider confirms acceptance or rejection, the sender must select the checkbox for that attempt before choosing **Send again**. Provider acceptance alone does not establish that the customer received, opened or accepted the proposal. Queued texts still need Auto SMS approval. The office reminder job cannot release a message.

Migration `0106_portal_delivery` adds the message purpose, previous attempt and verification date to `core.client_sends`. Each submission reserves all selected recipients under the document lock before contacting a provider. A reviewed resend references the preceding attempt. Concurrent submissions, even from separate browser tabs, cannot authorize a second copy. The post-signing thank-you has a separate purpose and retains the existing customer and signature checks.

For Grok and Codex, `proposals_sharing_status` and `change_order_list` report saved outcomes by channel. The change readback requires field pricing access. A true `heldForVerification` blocks repeats. The tools omit the address, message, private link and provider reference. Only an authorized signed-in sender can check or resend.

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
| CLP-010 | Only the signed-in owner can present and share a final sales proposal, create its client link and send it. Existing pricing and review holds still apply. | D-Tools-like sending | `sendProposal`, `POST /api/client-portal/proposals/:id/send` | S, B |
| CLP-011 | Email: from the send-from address, a short HTML note in Ben's words with a "View your proposal" button; idempotency key per send. Held (with the reason) unless switch + `OUTBOUND_ENABLED` + key + address. | Hard rule | `server/proposals/portal/outbound.ts` `sendEmail` | S "holds email…", "sends the email only…" |
| CLP-012 | Text through Auto SMS: opt-outs, Auto SMS switch and send mode (dry run → held, manual approval → queued), ClickSend held while sending is off. | Auto SMS is the one texting path | `sendText` | S "holds email and texts…" |
| CLP-013 | **Copy link** opens the authorized client page and records a copy. No email or text is sent. | Private link | `mode: 'link'` | S, B |
| CLP-014 | A link can be ready without a confirmed send. Copied, held, queued, skipped, failed or uncertain attempts do not create a send date. Check provider history before retrying an uncertain result. A confirmed send alone does not establish opening or acceptance. | Show "held" clearly | `client_sends`, `SendStatusLine` | S, B |
| CLP-015 | The reminder job can record a private follow-up for Ben to review. It never sends an email or text. A conversation already tracked on Today keeps its own follow-up date. | "remind after N days" | `server/proposals/portal/reminders.ts`, `jobs.ts` | S "reminders…" |
| CLP-020 | Client proposal page: cover, overview, scope, what's included by area (pictures, maker and model, system), services, payment schedule, terms, valid through, sticky total and Accept bar on phones. | D-Tools client portal | `ProposalPage.tsx` | B |
| CLP-021 | Options: optional items on/off, alternates (one per group, or none), service plan (or none). The total and schedule re-price on the server as they tick (rule lines PM / mobilization / invisible labor re-priced). Keys are positions (`o3`, `p1`): no internal ids reach the client. | "optional items … total updating" | `shared/proposals/client-choices.ts`, `repriceRuleLines`, `POST …/price` | S "prices the client's ticks…", B |
| CLP-022 | When staff present and share a revision, the existing authorized job link opens the current shared offer for that same quote. Private draft changes stay private. Choices, consent and signature apply only to the copy the client reviewed. Stale submissions require a fresh review. | Accepted snapshot = what they accepted | `applyClientChoices` | S |
| CLP-023 | Contract follows: the accepted copy's total is the project contract, the job and the milestones. | Same | existing hand-off (FLD-119..121) | S |
| CLP-024 | Accept and sign inline: name, drawn or typed signature (Sign's pad), consent; posted to ProTech Sign's signing endpoint (audit with IP, signed PDF, certificate). Signer name is the name the client typed. | Reuse ProTech Sign | `AcceptAndSign.tsx`, `requestSignature(..., { signerName })` | S, B |
| CLP-025 | After signing (e-signature only): the deposit invoice is issued once — the job's first invoicing milestone, source key `milestone:<invoice_milestones.id>`, kind `deposit`. | "Pay the deposit right away" | `ensureDepositInvoice`, `onProposalAccepted` | S |
| CLP-026 | **Pay the deposit** → the invoice's pay link (P1's pay page). If invoicing is not available, the page says so and shows the deposit instructions. | Same; never a dead end | `POST …/deposit` | S, B |
| CLP-027 | A thank-you after signing can use the latest staff email recipient only if the send was recorded and the recipient is still a client contact. The normal email switch applies. | Client can pay later from the email | `thankYou` | S (held path) |
| CLP-028 | Accepted copies remain fixed. Expired offers cannot be signed. A withdrawn offer with no current publication is unavailable. | FLD-117 states | `sharedProposalDetail` | S, B |
| CLP-029 | Client PDF download is off unless explicitly enabled on the shared proposal. The server checks the publication, job, link, status and permission, then prices the selected options. Signed records remain separate. Browser printing, screenshots and previously downloaded files are outside this control. | Optional client copy | `proposal-download.ts`, `allowPdfDownload` | S, B |
| CLP-030 | Opens: each client open counts; the first open notifies Ben and goes on the timeline; opens by signed-in ProTech OS people are not counted. | "opened (first view) / viewed count" | `recordView` | S "counts the client's opens…" |
| CLP-031 | Staff can see sending, views, acceptance, refusal and reminder details. Only finance-authorized staff can see when the invoice cleared. Link and send results omit this date. | D-39 / MNY-002 money visibility | `GET /api/client-portal/proposals/:id`, `statusFor` | S |
| CLP-032 | Admins and the authorized sender receive a notice once per step. Signed totals require scope-price access. Payment alerts require Account Balances access. The same checks apply to stored notifications, unread counts and phone pushes. | D-39 / MNY-002 | `notifyStep`, `notification-privacy.ts` | S |
| CLP-033 | The customer timeline retains portal steps. Field staff see generic document updates and job context. Contract totals require scope-price access. Only finance viewers see payment events. The original source key keeps historical rows and retries under the same rules. | D-39 / MNY-002 | `timeline()`, `timelineVisibility`, `timelineContent` | S |
| CLP-040 | One portal link per job (`/portal/<43-char token>`), sealed so Copy link always shows it; a new link (admins, project managers) stops the old one. | "one link the client can keep" | `server/proposals/portal/tokens.ts`, `POST /api/client-portal/jobs/:id/new-link` | S |
| CLP-041 | Public, no login, `no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, robots meta on the page, 120 requests a minute per address. | Security | `publicPortalRoutes` | S "is per job, unguessable…" |
| CLP-042 | A portal only opens its own job's proposals, change orders, invoices, signed documents and images (404 otherwise). | Security | `documentForPublication`, `documentForChangeOrder`, `portalAsset` | S |
| CLP-043 | Show each issued invoice and its remaining balance. Offer checkout only for a verified, open amount. | Portal | `money-mirror.ts`, `PortalHome.tsx` | S |
| CLP-044 | Show receipt date, method, invoice, gross amount, customer card fee and refunds separately. | Portal | same | S |
| CLP-045 | Signed documents: the signed PDFs (integrity-checked) of this job's proposals and change orders. | "signed documents" | `signedPdf` | S, B |
| CLP-046 | Proposal pictures uploaded in Proposals (login-only `/api/assets`) are served through the portal when one of its proposals shows them. | "line items with images" | `portalAsset` | S |
| CLP-050 | **Send to client** for a change order: Ben can approve and send a classified standard office change. Exceptions require a separate decision. Project managers can present approved orders to current client contacts. The private link starts the signature process. | One decision maker (LIF-045) | `sendChangeOrder` | S, B |
| CLP-051 | Client change-order page: lines (what changes), this change order, contract before, new contract total. | "price difference, new contract total" | `portalChangeOrder` | S, B |
| CLP-052 | Accept and sign: a Sign document from the change-order PDF with an acceptance page (signature, name, date boxes). | Reuse ProTech Sign | `acceptChangeOrder`, `changeOrderSignPdf` | S, B |
| CLP-053 | Decline with a reason: voids a waiting signing document, Ben told, timeline. Reopening an office offer requires manual presentation. A refused field offer keeps its refusal and can be revised separately. | "Decline with a reason" | `declineChangeOrder` | S, B |
| CLP-054 | Accepted: the amount captured with the signing PDF is frozen under the billing job lock. On a job made from a ProTech OS proposal the change-order proposal (FLD-123) is made, accepted and applied (project BOM and contract), and the job's price becomes the new contract. | "flows into the job's equipment/contract" | `finalizeChangeOrder`, `applyToContract` | S "…flows into the ProTech OS proposal project" |
| CLP-055 | Issue a positive change invoice once using the key `change-order:<id>`. A signed change on a ProTech OS contract must match the applied project change before invoicing or **Pay**. An application failure preserves the signature and flags review in Proposals. | "accept, sign, pay" | `ensureChangeOrderInvoice`, `POST …/pay` | S, B |
| CLP-056 | Contract before uses the accepted proposal total or job price, plus other signed and accepted changes for that customer. | Correct running contract | `contractBefore` | S |
| CLP-057 | The Sign completion hook and page loads can finish recording a completed signature. A saved signature never clears a contract discrepancy by itself. | Robustness | `syncChangeOrderSignature`, `onSignDocumentFinished` | S |
| CLP-058 | Job page: the client's status on each change order (sent, opened, accepted by, declined with the reason, paid). | Visibility | `change-order-client.tsx` | B |

## Interfaces

| What | Where | Notes |
| --- | --- | --- |
| `issueInvoice`, `invoicePayUrl` | `server/money/invoices-api.ts` | A deposit uses `milestone:<invoice_milestones.id>` and a change uses `change-order:<change order id>`. The portal checks the signed job, customer and exact invoice before returning a private link. |
| `onInvoiceIssued`, `onPaymentRecorded`, `onPaymentChanged` | `server/money/events.ts` | Refresh `core.client_portal_invoices` and `client_portal_payments` from the native ledger. A document clears only when the matching signed amount is fully covered. |
| `requestSignature(db, req, customerId, publicationId, { signerName })` | `server/proposals/os/client-link.ts` | New optional signer name. `shareProposal(..., { customerLink: false })` presents and shares without making a `/c/` customer link. |
| `repriceRuleLines(content, rules)` | `shared/proposals/pricing-rules.ts` | Re-prices existing rule lines in place. |

## What a customer has paid

The portal reads the latest invoice and associated payments together. Returning to a project, proposal or change refreshes the amount, including payments entered by the office while the customer was reading another page. Customer card fees stay separate. Refunds reduce the amount applied to the invoice. An open invoice shows only its remaining balance. A partial acceptance invoice may be paid while the full signed change remains partly invoiced.

Pending bank payments show **Processing**. Disputes, pending refunds and inconsistent records need review. A cancelled invoice shows **Cancelled**. If an older document lost its invoice link, the portal checks for an existing invoice before trying to recover checkout. It cannot reissue a cancellation. None of those states offers another payment through the portal. A returned or reversed payment reopens the applicable balance. The accepted amount and signature stay unchanged.

Payment events refresh the saved summary and notify the office on full settlement. Repeated events cannot add credit twice. A previous paid notice records that event and remains in history. Current status always comes from the native ledger, even if an older summary says paid.

For private readback, use `money_invoice_get` with CRM and Account Balances read access. Check `settlement.state`, `settlement.paid`, `paidCents`, `pendingCents` and `balanceCents` inside the settlement result. A disputed amount can reserve credit while under review. Only `settlement.paid` confirms coverage of that invoice. The tool omits the private payment link and cannot initiate a payment.

Covered by `tests/server/portal-settlement.test.ts`, `tests/server/client-portal.test.ts` and `tests/e2e/portal-settlement.spec.ts`.

## Data (migration `0036_client_portal.sql`, `core` schema)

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
3. Verify an open invoice and a cleared payment on a synthetic project using the local payment gateway.
4. Cron `/api/jobs/client-portal-reminders` is in `vercel.json` (does nothing while reminders are off).
