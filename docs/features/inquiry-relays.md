# Referrals from a shared email address

A referral platform may send several customers’ requests from one address. In an
enabled sales label, a recognizable referral notice or customer section with
contact details goes to **Inquiries → Needs review**. The reason starts with
**Check first**. The private preview shows the same warning before collection.

The CRM keeps the Gmail message ID, received time and original link. It leaves
the contact fields blank and creates no customer, lead or service ticket. Each
Gmail message remains separate. Checking the same message again preserves the
first record and any staff decision.

## Filing a referral

1. Choose **Open Gmail** if you have mailbox access. Confirm the person,
   property and request. The sending platform may represent many customers.
   Leave the inquiry pending if you cannot verify whom it belongs to.
2. Use **Find another contact** and check for an existing lead or project.
   Choose **Add to an existing lead** for the same work or **Start a separate
   lead** for confirmed new work at the correct property.
3. For a verified new prospect with no matching contact, use **New lead** in
   the pipeline with their confirmed details. Return to the original inquiry
   and attach it to that lead. Keep the one original message ID.

Grok and Codex can use `crm_list_inquiries` and `crm_get_inquiry` with CRM
editing access and `crm:read`. After a person confirms the match, include the
chosen `customerId` in `crm_get_inquiry` and use that version for
`crm_review_inquiry` with `crm:write`. The original link grants no Gmail access.
Filing the inquiry sends nothing.

This check recognizes common English notices in plain text and HTML. It cannot
identify every custom template. For an uncertain message outside automatic
collection, use **Check first** during manual entry. The check does not change
the selected label, enable collection, refile past mail or change the separate
Wix form parser.
