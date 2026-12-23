# Inquiries about more than one property

A builder may introduce several households in one message. In **Pipeline → All inquiries**, open **Needs review** and compare the original with the contact and installation site. A known sender or project reference alone cannot establish that every property belongs to one job.

**Check first** applies to a first-time sender as well as an existing contact. It looks for explicit counts of homes or sites, distinct numbered street addresses, two house numbers on the same street, or a numbered street followed by a second named street. Repeating one address with a common street or direction abbreviation and listing several devices or rooms are ordinary single-site cases. The check uses the supplied request, work description and address. It cannot verify addresses or identify households from prose.

If two explicit apartments or suites disagree, the request needs review even when the street and sender match. The check also compares those identifiers with the registered property and earlier messages about an open lead. A missing unit alone does not establish a conflict. Numbered devices such as TV #1 and TV #2 do not identify separate homes.

A held request stays in [Sales inquiries](inquiry-intake.md). It creates no contact, property, callback or ticket. CRM editors can read the original, confirm a single destination and use the existing review choices. Confirm each additional job separately. Replaying the same delivery keeps the original and any recorded decision.

For Grok and Codex, `crm_list_inquiries` defaults to unresolved reviews. Open the original with `crm_get_inquiry` and use its current version with `crm_review_inquiry` only after a person chooses the destination. No properties are inferred, no original message is copied into an audit reason and no reply is sent.
