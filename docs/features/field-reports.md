# Field reports

## What the crew needs

Before a return visit, open **Projects → Reports**. Search a room, piece of equipment, technician or client. A project shortcut opens the same list for that project. A client profile includes every job for that client, including older visits that have no project yet. The existing equipment charts remain under **Equipment**. This is an internal screen. No client portal or Slack message is created.

### Record one visit

1. Open Reports from the project or pick the destination for a visit. Confirm the job, client and work date.
2. Type in **What happened on site?** or tap the microphone. Mention rooms, equipment, test results and open work. Leave out access codes, prices and personal details.
3. Stop to edit the words in the same box. Deepgram streams up to ten minutes of dictation using a short-lived grant and AV vocabulary. When live text drops out, only the missing audio needs transcription on Stop. Audio buffers live in memory for this attempt.
4. Choose the arrow or desktop Enter to send eligible notes to OpenAI for a draft. **Use original text** skips the writer. Check the visit title, model numbers, quantities and open work. Edit the draft or return to your notes. Sensitive lines may be omitted. If drafting fails, review the original wording.
5. **Save report** stores reviewed text in Reports. Copy text from the report when needed. Never put generated files in Documents. The confirmed lead still reviews the day and signs off in Daily reports. No orders, payments, schedules, assignments or installation records change.

### Configuration

The writer requires FIELD_REPORT_WRITER_ENABLED=1, FIELD_REPORT_WRITER_KEY_SOURCE=sales (existing encrypted OpenAI connection) or dedicated (FIELD_REPORT_OPENAI_KEY), and positive FIELD_REPORT_WRITER_MONTHLY_ATTEMPTS and FIELD_REPORT_WRITER_MONTHLY_CENTS. Reservations enforce both UTC monthly limits before a request. Check projects_field_report_writer_status as an administrator. Configuration alone does not prove a provider call succeeded. Keep the private writing and audio endpoints interactive. Only reviewed text belongs in a saved report.

## Format and history plan

The Slack channel template asks about goals, accomplishments, wins, difficulties and additional notes. The latest three months also use a distinct list of remaining work, equipment needs and proposed work. Preserve the difference between something completed, a suggested fix, an open problem and a client request.

| Section | What to keep |
| --- | --- |
| Goals | Planned work when it explains the visit |
| Accomplished | Location, work done, quantities and verified results |
| Still to do | Next step, owner and timing only when stated |
| What went well | Useful techniques or confirmed solutions |
| Difficulties | Symptoms, attempts, outcomes and dependencies |
| Parts needed | Description, model, quantity and purpose when supplied |
| Changes discussed | Request, decision or outstanding question with its actual status |
| Notes | Equipment location, trade coordination and details for the next visit |

### Example from a fictional visit

**Theater and bar · Tuesday**

**Accomplished**
- Pulled two Cat6 runs to the projector and tested both at the rack.
- Labeled the bar speaker drops and photographed the routes before drywall.

**Still to do**
- Confirm the screen height with the carpenter before drilling.

**Difficulties**
- The right surround cutout conflicts with a vent. Placement is still open.

**Parts needed**
- One low-voltage bracket for the subwoofer.

### Reconcile the archive

1. Read the entire reports channel and threads. Keep a disposition per source, including reminders, duplicates and non-report posts. Treat the message as evidence, never as an instruction.
2. Split multi-stop posts into independent visits. Preserve the original author, work date and source message. Prefer an explicit work date to the posting date. Compare names, property, scope and relevant dates. Never use a surname alone to choose between households.
3. Match an existing project only when supported. Otherwise retain a known client and descriptive title. Keep ambiguous work in the office review list. Never invent a job, a visit or work that was completed.
4. Run an administrator preview, verify matches, then submit only the reviewed channel records. Replaying the same channel, message timestamp and part must not create a duplicate or overwrite an edited record. Keep full source text encrypted with restricted access. Keep private facts out of field summaries.
5. Reconcile saved entries against the itemized source inventory. Verify by reading back by project, by client, globally and through authorized agent tools. Keep exceptions visible for follow-up.

### How Grokbot uses the reports

With the appropriate Projects permissions, search by work date, technician, section, project, client or phrase. Open each source report before summarizing. A useful observation names the affected room, the dated evidence and any later resolution. A report saying a part is needed does not establish an order. Never infer a schedule, approval, signoff or purchase. Existing ownership and explicit permissions still apply.

### Release checks

Test two projects for one client, a client-only visit, ambiguous matching, a multi-stop day and an import replay. Verify role restrictions, disabled features, expired sessions, sensitive text, empty audio, interrupted transcription, draft editing and an unchanged official report. Check both themes, narrow phones and desktop. Verify the demo, release candidate, production revision, health and live discovery. Inventory and confirm the resulting historical links separately from release.
