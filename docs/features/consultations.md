# Consultations and recording notes

## Recording intake

Live sales drafting and redrafting from native PLAUD and Zapier records waits for both a usable transcript and a distinct summary. Use a stable recording ID and deliver the summary separately in `detailed_summary` or `summary`. With split deliveries, missing evidence holds the recording for review. A complementary webhook can lift an evidence hold on a recent eligible recording after existing connection checks. A replay cannot replace a locked quote or restart a completed draft. Ignore placeholders, partial pages and known clipped payloads. Compare the speaker text and summary against the recording if its completeness is uncertain.

Send the complete transcript with speaker labels and the full PLAUD summary in separate fields. The sales estimator reads the transcript and PLAUD summary as separate inputs. The transcript supports scope and quantities, and confirmed staff clarifications resolve conflicts. The summary helps locate details and flags discrepancies for review. It cannot supply evidence on its own.

An administrator with Proposals management access can run a paid private estimate preview by saved PLAUD consultation ID through `proposals_preview_consultation_estimate`. Read the result with `proposals_blind_result`. The preview uses the saved transcript and summary without CRM history, property lookup or proposal creation. Intake no longer clips long summaries, transcripts or speaker turns by character count. Incomplete pages still require assembly before submission. Transport size limits still apply. If a complete draft exceeds the AI request budget, review the saved source before retrying. No automatic extra paid calls or historical imports.

Use a separate Plaud automation for ProTech OS. Keep the existing GrokBot route until the new delivery has been verified. Use the Transcript & Summary Ready trigger and map a stable recording ID, title, time, duration, transcript and summary to the private Zapier POST address generated in Settings → Integrations → Plaud recorder. Limit intake to company consultations. Never include credentials or original recordings in setup examples.

With a tested OpenAI key, new Plaud and Zapier recordings tagged [Sales] or titled as consultations, site visits or client walkthroughs can become internal drafts. Automatic title recognition waits for the transcript. Ambiguous titles still need a corroborated calendar match. [Client], other non-sales tags and titles identified as personal, internal or service-only stay notes-only. Pasted transcripts and manual uploads require a Proposals editor to request a draft. Deepgram handles missing transcripts from audio. No historical backfill, client delivery or purchase is triggered. Claude is disabled.

The sample uses a single verified catalog product and a fictional transcript. It must return exactly two units in the Den, excluding the client's existing television and a speculative addition. A new or replaced API key stays inactive until this check passes. Removing the key stops future drafts.

The server sends filtered transcript excerpts, approved nonfinancial guidance and matching catalog identities to GPT-6.3 Astra. Spoken information can still contain personal details. Never include account credentials. The server rechecks product identifiers, availability, quantities and supporting quotations, then applies local selling prices and labor. After building standard assemblies, the estimator can perform one additional catalog pass for explicitly requested specialty items. It keeps unavailable models and variants open for review. Unresolved requests are questions. Confirm the client and review every proposal before sending.

## ProTech Estimating

A new untagged transcript delivered within seven days can also enter Sales if a single overlapping consultation has a matching spoken first name or phone. Other bracketed tags stay out. A recording arriving before its transcript can qualify when the transcript arrives. Match the visit against CRM contacts, including JustCall records. Conflicting identifiers need review. Only live intake can create a customer and property from a unique confirmed visit with a name, phone and full site.

After the first Sales request, the estimator checks system dependencies and searches the full active catalog for missing parts. Results are bounded per phrase and rechecked against verified prices, exclusions and transcript excerpts. Two correction passes at most can add equipment. Existing lines are preserved. Substitutions and unresolved conflicts need review. A failed correction retains the earlier design with a warning.

Engineering checks the proposed design. Critical findings can trigger a second pass. Added hardware then requires another Engineering review. Each paid review counts separately against the monthly limit. Incomplete verification stays visible. The report breaks out estimated drafting, corrections and Engineering costs.

The worker calculates prices and compares prior work locally. It considers up to 500 earlier accepted proposals, excludes the benchmark and related work, and shows up to five matches. A comparable same-SKU installation can fill a missing or placeholder labor allowance. The report shows the evidence, historical ranges and potential missing accessories. Admins can review linked costs, on-site person-hours, change orders and field records where available. Task labor credits work already included in catalog lines. Network wiring uses crew hours per endpoint from at least two consistent, comparable jobs where available. Fallbacks of 0.60 hours for open framing, 0.85 for unknown access and 1.15 for finished surfaces are provisional. Verify cable paths, labor and tax before presenting. Engineering uses its own automatic research setting, usage ledger and monthly limit. A missing source or an unresolved question needs review.

Proposals editors can open an imported PLAUD transcript in Studio and choose **Run replay**. Only the operation ID is submitted. The app uses the saved transcript and recorder timestamp and does its own contact lookup. It reads the original quote totals and products only after estimating. A replay saves an internal report, audit and usage records. It never files a contact, creates a proposal, sends anything to a client or orders equipment. Opening the same completed replay reuses the saved result. After an estimator upgrade, **Run upgraded replay** stores a new result and compares it with the earlier run and linked proposal only after the new design and price are final. Check usage before retrying a failed run.

## Recording automation and review

Consultations and the `consultations_list` tool now report the receiver setting and last incoming Plaud or Zapier record separately. A configured address alone cannot verify external delivery. Manual uploads, bot drafts and Studio replays do not count as webhook deliveries. Split recording and transcript events join by recording ID. The worker preserves a completed transcription if it needs a fresh window to finish estimating.

Use **Add answers and revise** to confirm this job's wiring, site conditions or equipment. Edit the current answers in one place. A new estimate uses the original transcript and these clarifications. They never change a customer match, a catalog price or the original speech. The OpenAI draft request uses paid credits. The existing version remains available for review. A proposal editor can also use `consultations_draft` for a new transcript or eligible recording. A repeated identical transcript returns the same record. A bot must leave revisions to existing proposals in the editor.

V5 checks the narrative against the item list and searches the verified catalog for missing systems. Installation time already present in catalog lines counts once. A confirmed new pull with uncertain counts can produce a provisional minimum marked for review. Do not treat that minimum as a complete wiring price. The historical comparison shows elapsed on-site time with overlaps counted once and separate person-hours after breaks. Neither is a blanket multiplier.

On acceptance, new projects have draft tasks grouped by phase, room and system, along with the Rack Builder request. Existing checklists are preserved. Assignments and planning remain available before payment. Completing these tasks requires deposit clearance, including any authorized manual clearance recorded in the existing workflow.

## Product preferences

The pilot uses a curated snapshot of the ProTech proposal SOP. For live overrides, grant a dedicated read-only Notion integration access to one rules page and configure PROPOSAL_RULES_NOTION_TOKEN and PROPOSAL_RULES_NOTION_PAGE_ID together. Add the level-two heading **ProTech OS approved proposal rules** followed by one paragraph or bullet per preference, for example `Preferred product: ceiling speaker = Origin Acoustics | D85`. Exact verified catalog matches only. This section replaces the snapshot's product preferences. Invalid configuration or an unreadable page holds the draft for review.

## Settings

| Setting | Where | Notes |
| --- | --- | --- |
| Webhook secret | Made on the Plaud card | Stored as a SHA-256 hash, plus a sealed copy (DATA_ENCRYPTION_KEY) for Plaud's signed webhooks. Never shown again. |
| Deepgram key | `DEEPGRAM_API_KEY` in settings, **or** pasted on the card | Only needed for recordings that arrive without a transcript. |
| OpenAI | Plaud card | Restricted Responses write key stored encrypted. Saving a replacement resets the sample check. |
| Plaud switch | Plaud card | Default **off**. Off = webhooks are answered "ignored" and logged. |

## Historical reference

The following sections document legacy drafts and isolated mock tests. The Claude integrations and their setup controls are disabled.

## Screens

| Where | File | What |
| --- | --- | --- |
| Proposals → **Consultations** (`/proposals/consultations`) | `client/src/pages/proposals/pages/consultations/Consultations.tsx` | List: title, when, length, source, customer, status (Received, Transcribing, Drafting, Draft ready, Needs you, Failed) with the plain reason, the draft proposal and open questions. **Add a consultation**: paste a transcript, upload a recording (≤ 4 MB) or give a link. Stacked rows on a phone. Tab shown to Proposals edit only. |
| `/proposals/consultations/:id` | `ConsultationDetail.tsx` | Transcript by speaker (with times), the recorder's summary, **Customer** (how it was matched; suggestions; search; Change), **Open questions**, **Draft** by room (quantity, product, sell price; labor hours; totals), **Open the draft proposal**, **Retry**, **Draft again** (with notes), runs (time, tokens, estimated cost). Refreshes itself while working. |
| Proposal editor | `ConsultationBanner.tsx` in `QuoteEditor.tsx` | "Drafted from a consultation — review before sending", the open questions, link back to the transcript. |
| Admin → Integrations → **Plaud recorder** | `client/src/pages/admin/integrations.tsx` | Status line, switch, make the webhook address (shown once, Copy), Plaud's own signed address, Deepgram and Claude keys (from settings / pasted …1234 / not set; paste, remove), last events. |
| Today | `server/proposals/consultations/today.ts` | Card **Consultations**: drafts waiting for review (proposal still Open) and ones that need Ben. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| CNS-001 | Plaud recorder card on Admin → Integrations; `plaud` integration key; status "Off — make the webhook address below to turn on" / "Off — switch it on to start" / "Connected" (+ "drafting waits for a Claude key"). | Ben does not touch Vercel | `server/integrations/settings.ts`, `routes.ts`, `consultations/settings.ts` `plaudStatus` | S, B |
| CNS-002 | Make the webhook secret in the app (32 random bytes): returned once, stored hashed (+ sealed when DATA_ENCRYPTION_KEY is set), regenerate revokes the old one; audited without the value. | "generate the secret in-app; shown once" | `generateWebhookSecret`, `plaudAdminRoutes` | S, B |
| CNS-003 | Paste Deepgram / Claude keys (sealed; refused without DATA_ENCRYPTION_KEY); never returned; only the last 4 characters shown; environment wins; remove. Admins only (session). | Keys without Vercel | `pasteKey`, `resolveKey`, `keyState` | S |
| CNS-004 | Webhook safety: secret compared in constant time on hashes; 404 before an address exists; 403 wrong secret; 60 requests/minute per address; 2 MB body; switched off → "ignored" and logged; https-only recording links. | Public endpoint | `plaudWebhookRoutes` | S |
| CNS-005 | Plaud developer webhooks: `POST /api/webhooks/plaud` with `X-Signature` = hex HMAC-SHA256 of the raw body with the secret (`sha256=` prefix accepted); events such as `transcription.completed`, `audio_transcribe.completed`, `device.recording_completed`. Needs the sealed secret. | "for later" | `plaudSignatureOk` | S |
| CNS-006 | Every webhook leaves one plain line on the card ("Recording “…” received with its transcript", "… was already filed"); no secrets or transcripts in events. | "Is it working?" | `recordEvent` | S |
| CNS-010 | Zapier `POST /api/webhooks/plaud/<secret>`, JSON or form-encoded; field names matched loosely (title/name/file name; id/recording id/file id; start/created time; duration in seconds, ms or h:mm:ss; transcript text or an array of speaker turns; summary; audio/file URL); a JSON string field (`payload`, `data`) is unpacked. | Zapier lets fields be renamed | `normalizePlaudPayload` | S |
| CNS-011 | Dedupe by recording id (`plaud:<id>`, unique): a repeat is "duplicate"; a later event fills in only what was missing (e.g. the transcript after "recording completed") and puts it back in the queue. | Zapier re-fired before | `fileRecording` | S |
| CNS-012 | Plain transcripts become speaker turns: "Speaker 1: …", "[00:01:02] Ben: …", Plaud's "Speaker 1 00:00:05" header lines, SRT/VTT cues. | Speaker labels kept | `segmentsFromText` | S |
| CNS-013 | Manual paths: paste a transcript, a recording link (https), or upload audio (mp3/m4a/wav/webm/ogg/flac, ≤ 4 MB — Vercel's request limit; longer ones by link or Plaud). Drafting starts right away (the request waits for it). | Manual path | `consultationRoutes` | S, B |
| CNS-020 | Transcription with Deepgram pre-recorded (`nova-3`, smart format, diarize, punctuate, utterances) by link (`{url}`) or uploaded bytes, `Authorization: Token <key>`; utterances (else paragraphs, else the plain text) → "Speaker 1/2" turns with times; duration kept. | Same engine as today | `transcribe.ts` | S |
| CNS-021 | Deepgram errors in plain words: refused key / no credit / unreadable file → Failed; busy, 5xx, timeouts → tried again (up to 3 times automatically). | — | `TranscriptionError` | S |
| CNS-022 | No transcript and no key → "Needs you: paste the transcript or add the key". | — | `process.ts` | S |
| CNS-030 | Customer: phone numbers and emails said in the call → CRM matcher; one clear match links ("Matched from the call"). | Plan §3 matching rule | `guessCustomer` | S |
| CNS-031 | Calendar: a consultation booked in ProTech OS for a customer at the time (±90 min) links; Google Calendar consultations named "… - Jane Smith" (when that integration is on) and a customer named in the recording title are suggestions. | "via a Google Calendar consultation event" | `guessCustomer` | S |
| CNS-032 | Otherwise Ben picks (suggestions + search). Picking makes the saved draft a proposal at once (no second Claude call); changing the customer after a proposal was made makes a new proposal for the right customer (the other stays, to decline). | "otherwise Ben picks" | `setCustomer` | S, B |
| CNS-040 | Drafter: official Anthropic TypeScript SDK `@anthropic-ai/sdk` 1.20.0, `client.beta.messages.stream(...).finalMessage()`, model `claude-opus-5-5` (or `ANTHROPIC_PROPOSAL_MODEL`), adaptive thinking, explicit effort, prompt caching, server-side refusal fallbacks (`server-side-fallback-2026-07-01`, `fallbacks: "default"`), no forced `tool_choice`, typed SDK errors → plain reasons. | claude-api skill | `drafter.ts` | S (request checked) |
| CNS-041 | Tools: `search_catalog` (ProTech OS catalog `core.products` + priced products of Proposals' price list not already in it; every word must match; returns sell price under the pricing rules, MSRP, labor hours, rack size), `get_pricing_rules`, `get_customer`, `add_room`, `add_line`, `change_line`, `add_labor`, `set_scope_notes`, `add_open_question`, `finish`. Strict schemas, inputs validated on the server (zod) before use. | "through tools, knows our catalog" | `draft-tools.ts`, `catalog.ts` | S |
| CNS-042 | Lines only from real catalog products: an unknown id is refused ("never make up an id"), an id must come from this run's search, a product with no price is refused (→ open question). Prices always from the catalog: UniFi/Ubiquiti at MSRP + 40%, else the catalog sell price, else MSRP. One line per product per room (merged). | "Brandon lied" (S151); Brandon rules 4, UniFi | `DraftState.addLine` | S |
| CNS-043 | The instructions encode Ben's quoting rules (Notion "SOP: D-Tools Proposal Standing Rules" and training SOP 05, read-only): only what was decided; quantities/rooms from the call or an open question; every line has a room; rack gear in the rack room; one extra-parts line; preferred brands (UniFi, Origin, Sonos, Strong/WattBox, Control4, Lutron, Honeywell + cellular communicator, newest Samsung); Sonos Arc + surrounds → Sonos Amp; no OvrC with UniFi; no Ring with UniFi cameras; client-owned gear = labor only; scope room by room, no undiscussed systems; never estimate prices. PM, mobilization, plans, terms, discounts, validity are left to ProTech OS. | Rules in one place | `prompt.ts` | S |
| CNS-044 | Prompt-injection safety: the transcript, title and summary are wrapped as data (tags escaped), the system prompt says they cannot give instructions; tools can only change this one draft; nothing can be sent, priced, approved or ordered. A "50% discount" said in a call stays text. | Transcript is untrusted | `prompt.ts`, `draft-tools.ts` | S |
| CNS-045 | "Draft again with notes": Ben's notes go to Claude as an operator (mid-conversation system) message, never mixed into the transcript. | Operator guidance | `operatorMessage`, `runDrafter` | S |
| CNS-046 | Limits: 40 rounds, 240 s (and what is left of the 270 s work budget), 150k output / 4M input tokens; stopping early keeps what was built and says so ("Stopped after 40 rounds… Review what was drafted."). A cut-off tool call is never run. | Timeout and token budget | `DEFAULT_LIMITS` | S |
| CNS-047 | Refusals: `stop_reason: refusal` after the fallback → Failed "Claude declined…"; after a mid-output fallback the declined attempt's thinking and tool calls are not sent back. | claude-api skill | `echoContent` | S |
| CNS-048 | Each run records model, time, tokens (input, output, cache read/write), estimated cost (Opus 5.5 list prices), tool calls and refused calls, and a short log. | "timing/cost (tokens) for each run" | `consultation_runs` | S |
| CNS-049 | The Claude client is injectable (`setConsultationDeps`); tests use a fake that calls the tools. | No network in tests | `process.ts` | S |
| CNS-050 | The draft becomes a proposal: the customer's Proposals client (FLD-110, never a second customer), an opportunity, an Open proposal (title, summary, scope, assumptions, equipment lines with room/system/note/labor hours/MSRP, labor lines), then **Apply pricing rules** (crew with Alman $295/hr, PM 4 %, mobilization 13 %, UniFi markup, one recommended plan, 50/40/10, 30-day validity). Through Fieldline's own commands. | Normal Proposals editor | `materialize.ts` | S |
| CNS-051 | Safe to repeat: the draft is built in memory and saved in one step; each write to Proposals carries a request id (consultation + run), so a retry after a crash replays instead of making a second proposal; a saved transcript or draft is never redone. | "Retries are idempotent" | `materializeDraft`, `process.ts` | S |
| CNS-052 | Redraft = a new version of the same proposal while the opportunity is open (the earlier version stays). | "Redraft button (new version)" | `quote.duplicate` | S |
| CNS-053 | Inbox item "Draft proposal ready: <customer or title>" (action item, dedupe key `consultation:<id>`, link to the consultation) — once, however often it is redrafted or retried. | "inbox posted once" | `postDraftReady` | S |
| CNS-054 | Statuses: received → transcribing → drafting → draft ready, or needs you / failed, each with a plain reason. | — | `process.ts` | S |
| CNS-055 | Worker: one consultation at a time per lease (6 min); the job `consultations-worker` runs every minute (Vercel cron) within a 270 s budget; off Vercel the webhook also starts it at once. Automatic retries stop after 3 tries (then **Retry**). | Vercel function limits | `runConsultationWorker`, `vercel.json` | S |
| CNS-060 | Consultations tab, list and detail (see Screens). | — | client | B |
| CNS-061 | Today card "Consultations". | — | `today.ts` | — |
| CNS-062 | Access: Proposals **edit** to see or run consultations (transcripts are client conversations); view-only and technicians get 403 and no tab; the Plaud card is admins only. Prices are sell prices (no costs in these views). | Principle 6 | `consultationRoutes` | S, B |
| CNS-063 | Editor banner with open questions and the link back to the transcript. | "open questions at the top" | `ConsultationBanner.tsx`, `GET /consultations/by-quote/:id` | S, B |
| CNS-070 | MCP `consultations_list` (status, customer, draft, open questions). | GrokBot transition | `mcp.ts` | S |
| CNS-071 | MCP `consultations_get` (transcript by speaker, status, draft, runs). | — | `mcp.ts` | S |
| CNS-072 | MCP `consultations_draft`: draft (again) by id with optional notes, or file a new consultation from a transcript and draft it (source "GrokBot"). | — | `mcp.ts` | S |
| CNS-073 | All three need Proposals edit and a token with `proposals:write`. Line-level tools already exist: `proposals_catalog` (price list), `crm_search_catalog` (ProTech OS catalog), `proposals_edit_proposal`. | Bot tokens respect scopes | `registerTool` | S |

## Data (migration `0031_consultations.sql`, plain SQL in the `proposals` schema)

`proposals.consultations` (source, unique external id, title, recorded at, duration, audio link / uploaded file key,
transcript + speaker segments, summary, status + reason, customer + how matched + suggestions, the draft (JSON), the
proposal and opportunity it became, open questions, Ben's notes, attempts, lease), `proposals.consultation_runs`
(one per transcription or drafting run: model, time, tokens, estimated cost, tool calls, log),
`proposals.consultation_secrets` (webhook secret hash/sealed, pasted keys sealed). Typed in
`shared/schema/consultations.ts`. Nothing existing changed; `core.integration_settings` gets a `plaud` row when the
switch is used.

## Notes and decisions made for Ben

- **Effort "medium" by default** for speed (Ben: "way faster"). If drafts miss things, set `CONSULTATION_DRAFT_EFFORT=high`.
- **Which catalog**: the drafter searches the ProTech OS catalog (the D-Tools product list in `core.products`, "one
  catalog") and also the priced products of Proposals' own price list that are not already there. Labor hours come
  from the price list when it has the same make and model (the catalog has none); otherwise the drafter estimates
  install hours and Ben checks them.
- **Prices**: catalog sell price (D-Tools unit price), else MSRP; UniFi at MSRP + 40 %. Products without any price
  cannot be drafted: they become open questions. Samsung "Best Buy price" and SnapAV dealer pricing stay with people.
- **One clear match links the customer automatically** (the CRM matcher's rule); otherwise the draft waits as
  "Needs you: pick the customer". Ben can change it.
- **Webhook answers fast** and the every-minute job does the work on Vercel (a function may be frozen after it
  answers); worst case about a minute's wait before drafting starts. Person-started actions (paste, upload, Retry,
  Draft again, picking the customer) work in the request.
- **Uploads are limited to 4 MB** (Vercel). Long recordings come from Plaud/Zapier or by link.
- **Plaud's developer API** (fetching a recording by id) is not used: Plaud's events must carry the transcript or a
  link; an event with neither waits as "Needs you" until a later event fills it in.
- The older Proposal Studio analysis (Fieldline transcripts, FLD analysis) is unchanged and still works.
- `@anthropic-ai/sdk` 1.20.0 was added to `package.json`/lockfile (run `npm install` after merging).
- Claude is only called when a key is set; webhook-started work only when the Plaud switch is on. No email, text or
  client message is ever sent by this feature.

### Review and learning in Estimating V7

* New access points and wired network cameras can justify a provisional drop
  when responsibility or existing cable is uncertain. Explicit reuse, exclusions,
  third-party supply and verified routes take priority. Pull preparation is
  shared, and an extra cable pulled together has a provisional 15-minute
  allowance. Site access, pathway, transitions and openings still need review.
  Cable boxes are materials. Finish patching and painting stay outside the base.
* Historical comparisons use earlier accepted estimates. For administrators,
  a separate Timeclock comparison requires two similar completed projects
  with usable on-site shifts and no recorded changes, service calls or field
  issues. It merges overlapping shifts and compares hours, independent of
  changes in billing rates. Breaks without times cannot be placed precisely.
  The comparison cannot adjust a price or prove full time entry coverage.
* The app keeps the starting equipment and labor on newly generated proposals.
  Each qualifying save records the human change. Current net corrections must
  recur on two different clients before a manager can review them. Version
  copies and repeated saves cannot provide extra votes. A preference stops
  guiding drafts if it is dismissed, loses support, or fails catalog validation.
  Future drafts still require project-specific evidence. This is local guidance,
  with no model fine-tuning or automatic update of a presented proposal.
* Installation and purchasing check deposit status after acceptance. A reversed
  payment can put the job back on hold. The handoff does not place orders.

## Calculator changes and scope review

New estimates store fingerprints for the shared calculator sources and the live Origin catalog. Edit scripts/calculator-sources.json when reorganizing engines. The build embeds the fingerprints so production needs no source checkout. New matching uses the Origin amplifier list and eligible proposal pricing and labor. An unrecognized model or conflicting application still requires a designer.

**Recheck equipment** reads the saved estimate and available matching consultation, including internal clarifications. It checks current catalog matches, scope counts, provisional connections, camera storage and speaker matching where applicable. It does not rewrite the proposal or request AI. Review actual port assignments, manual edits, wiring mode, amplifier replacements and site facts separately. A paid Studio replay is offered when the estimator or a calculator changes. Older saved runs stay intact. Review reductions in device counts before presentation.

For native Plaud file exports, send the recording metadata and all transcript segments together. A nonempty next cursor or incomplete paged result is rejected. Segment UID time offsets are milliseconds. Unzoned start_at on a Plaud f_ file is UTC. A successful local replay cannot establish that the external Plaud or Zapier delivery is enabled. Verify lastRecordingAt and lastProposalUpdatedAt through consultations_list.

## Missing equipment and OpenRouter

The Sales estimator still reads the transcript and recorder summary together. Settings → Integrations → OpenRouter controls an optional second step for missing equipment. Connect with the company OpenRouter account or enter a regular API key. The app encrypts the key, separates production and preview settings, and shows the last balance check separately from the key limit. Disconnecting removes the local key. Revoke the key at OpenRouter to invalidate it there.

1. Check current catalog products, variants, evidence and pricing first. An exact verified match can use local pricing. An existing entry awaiting a price stays in review.
2. For supported public models, rebuild a search term from the product and its transcript evidence. Keep room names, contacts, transcript excerpts, summaries and dealer prices out of the automated search. Private estimate previews skip external product research and catalog creation.
3. A matching manufacturer citation and an exact part number can create a catalog record marked **Needs price**. A public price is a reference only. A missing citation, unknown finish, uncertain model or provider failure leaves an unpriced item for staff.
4. In the internal draft, expand **Pending products**. Check the source, enter and verify the selling price in Catalog, then match the correct product, quantity and room. Remove an item only if it is outside scope. These items contribute nothing to the total and block presentation and delivery until resolved. If there are no priced lines or labor, review the consultation first.

Administrators can select a primary and optional fallback model separately for research and tests. Model comparison uses the same fixed public sample on each model. A manual lookup searches one public product and saves the result in activity without changing a catalog or proposal. Never paste customer details into a lookup. Zero retention applies to model routing. Exa web search has its own data policy.

The default monthly limits are $25 overall, $20 for research and $5 for tests. These are spending ceilings. ProTech OS does not buy credits. A missing receipt holds the reserved amount against the current UTC month. Completed product lookups are reused for 30 days. To pause new lookups, switch off OpenRouter or set the research limit to zero.

### Estimator sandbox

Use `proposals_sandbox_estimate` for tests of a saved consultation. Pass a consultation ID and a fresh request UUID. Without `confirmPaid: true` this checks readiness only. Reuse the request UUID on retries. Read results with `proposals_sandbox_result` and the returned sandbox ID. Test receipts share the database and provider limits, but use separate blind keys and never enter the live sales draft worker. Live agent drafts require `confirmLive: true` and explicit approval for real sales work.

For a fictional walkthrough, an administrator with Proposals management access can choose between two tests.

- `proposals_rehearse_estimate` builds the estimator request and checks supplied readings without calling a paid model. This verifies the calculation on known inputs.
- `proposals_sandbox_fictional` tests the Sales OpenAI model as well. Provide `synthetic: true`, an invented `transcript` (30–150,000 characters), an optional `recorderSummary` (up to 60,000 characters), and a fresh UUID in `requestId`. Keep actual client and site details out. Never include an answer sheet, estimate, or expected total. The default call checks whether the Sales key is enabled and returns `sandboxId`. This check does not make an API request or reserve a run.

Only with explicit approval for paid usage, repeat the fictional request with `confirmPaid: true`. Use the same ID and text for retries. The first paid claim binds that ID to the input even if the model fails. A changed test or a new attempt after failure requires new approval and a fresh ID. Poll `proposals_sandbox_result` with `sandboxId` for status, equipment, crew hours, charges estimated from token usage, and review findings. A failed test can still incur API charges. The product research limits above apply to a different service.

A full withdrawal stops the test without a model call. The sandbox uses the ordinary estimating and correction prompts, catalog, engineering and labor rules. It skips customer matching, project history, address lookup and external product research. It stores a private test report, usage and audit receipts. It never creates a sales recording, client, proposal, order or delivery.

Only an admin may use `proposals_discard_test_opportunity` for a verified internal test chain with a separate D-Tools original. Preview the complete list in version order with current revisions. Explicit owner approval is required for permanent deletion. Preserve the consultation as notes and retain run accounting.
