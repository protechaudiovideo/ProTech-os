# Service handoff and the owner’s guide

## At the property

1. Confirm each installed unit on the project. For a line tracked by the room inventory workflow, only installed stock counts. Each lot carries its room, serial when known and installation date from the recorded install. Staged, delivered, damaged or returned units stay out. The service register uses the project’s confirmed quantity for untracked lines. Separate serial entries with a line break, semicolon or vertical bar in unit order. If the number or identity is unclear, check each unit in Service.
2. Open **Closeout → Update the service register**. A documented client handover also syncs this register, including for clients who decline a plan. If the property is ambiguous, match it first and retry. The service step stays open until the property and support owner are confirmed.
3. In **Service → Sites → Edit unit**, check the room, brand, model, serial, installation and warranty dates. Editors can also update **Warranty until** in the register. Leaving the field saves the date. Viewers can read the date. Choose the instructions the client practiced and enter the manufacturer’s public guide for the exact model. Configuration references are staff-only document identifiers. Use the existing protected account area for credentials.
4. For equipment added by hand, choose the registered project and actual installation date to include it in the guide. Items marked **Site only** stay in the support register.
5. Record training and the person responsible for support in Closeout. In **Owner’s guide → Review support and delivery**, check the tasks the client demonstrated. Capture receipt of the exact guide separately.

## While a product is in question

An open model, finish or fit check pauses printing, confirmation of receipt and portal access to this job’s guide. Resolve it in [Receiving and staging](room-fulfillment.md#check-a-model-fit-or-finish). Undoing an installation cannot clear the check. The support team keeps existing records, serials and service replacements. A disputed manual count cannot create new register units. Installation history from the room stays available. Staff can still review unaffected devices.

After verification, update the register, confirm the actual equipment and review any changed guide. Earlier receipts stay attached to their original version. A changed guide needs its own approval before the client can see it.

## Verify and share

- A service manager checks ProVision’s current phone number, 24/7 availability and any public request link against provider documentation. Record the source reference and verified dates. This contact is company-wide. An expired or withdrawn contact disappears from guides. Never substitute an unconfirmed number.
- A selected plan and a provider enrollment are separate from active coverage. The customer guide requires accepted, active support terms for this exact site within the coverage dates. A decline suppresses the coverage claim. Unconfirmed coverage stays unconfirmed.
- Preview the web guide and open the printable PDF. Both use the installed units and the same prepared text. Neither contains private notes, cost, passwords, network identifiers, configuration references or login links.
- Only use **Show on client portal** when authorized to share. Confirm the client and review the exact version first. The existing private portal is required. This action sends no email or text. Equipment, contact or coverage changes can hide the guide until reviewed again. Replacing the portal link also requires a fresh review.
- **Hide from client portal** withdraws online access. Earlier downloads and printouts remain with the client. Generate a new copy after corrections.

## When support is needed

Open the site and keep work on its original ticket. A conversation by itself does not prove a fix. For a return, assign the ticket, select the installed unit, then record delivery, physical replacement, successful retest and credit status separately. The ticket stays open until the return is complete and a resolution is recorded. The replaced unit remains linked to its successor.

When a Time Clock entry fits several open cases, use **Assign time to this ticket** on the correct case. The same entry cannot be billed on another ticket. Only service managers can select a Time Clock project linked to this job and customer. Review matching service logs and Time Clock entries before preparing billing. **Same work** counts the log once, including a courtesy fix. **Separate work** preserves both entries. A match requires the same local day and minutes and a compatible worker. This review changes neither Time Clock nor payroll. The regular billing approval still applies.

## Personal follow-up

A usable handover schedules one private Today entry six calendar months later. The operations owner can review the installed system and any open service cases. A recent conversation suppresses a routine reminder. A missed call or voicemail does not. Open cases direct the owner to service follow-up first. A case at another property for the same client appears as **Other property** and links to its own ticket. Equipment and coverage stay with the original property. Record the outcome, with a future date for **No answer** or **Call later**. This never dials, sends, closes a ticket or starts a marketing sequence.

The owner is selected by `PROTECH_OWNER_USER_ID` or, when unset, the sole eligible active administrator. Multiple eligible administrators without an explicit owner prevent access. The recent-contact window defaults to 14 days before the due date. `SERVICE_RECENT_CONTACT_DAYS` can set a whole number from 0 to 90.

## Agent access

- Read `productCheckOpen` on `service_site_equipment` and `service_guide_preview` before relying on an installed model. The private preview lists the remaining checks. Keep the dispute and the underlying records private.

- `service_site_get` lists handovers, training dates and support contact status. `service_site_equipment` lists active units. Use `service_equipment_add` or `service_equipment_update` with the site and register record IDs. Keep private links and credentials out.
- `service_guide_preview` needs Service and Projects management and Service, Projects and CRM read scopes. Only the `guide` object is the customer projection. Other fields are for staff. Human verification, demonstration, receipt and portal approval stay in the signed-in app.
- `service_ticket_get` shows time matches, work dispositions and returns. `service_return_record` can start a return and log confirmed delivery. Installation, retest, credit decisions and time review require a signed-in person. Agents cannot approve billing or mark coverage.
- `core_today` accepts `service-check-ins` for the owner with core, CRM and Service read scopes. `service_personal_calls` provides the complete due list with CRM and Service read scopes. The signed-in owner records personal outcomes.

Migration `0094_service_guides` requires the room inventory (`0091`) and handover (`0093`) schemas. It defines no default telephone, enrollment or customer release. It preserves legacy rows. Sync individual projects after reviewing installed quantities. To withdraw a customer's copy, hide it before reverting application code. Keep recorded replacement and review history intact.
