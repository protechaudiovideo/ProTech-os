# Button

Buttons start an action; there is exactly one primary button per screen or sheet.

- **Primary** (`brand` fill, `on-brand` text): the one thing this screen is for (Complete visit, Send proposal, Mark delivered). On phones it is full width at the top of the content, with a square secondary "…" button beside it for everything else (Jobber's pattern).
- **Secondary** (`brand-soft` fill, `brand-ink` text, no outline, as in Apple's apps): other actions that sit next to the primary, and the square "…" button.
- **Ghost** (`brand` text): low-weight actions such as "View all" in a section header.
- **Danger** (`danger-soft` fill, `danger` text): delete, void, cancel. Always behind a confirm sheet that names what is lost.
- Use 14px semibold labels and 12px corners. Default desktop height is 36px, small 32px and large 40px. Aim for 44px touch targets.
- Labels are verbs in sentence case: "Add package", never "ADD" or "Submit".
- While working, the label changes ("Saving…") and the button is disabled; never a spinner alone.
- **Flat controls.** Use solid or lightly tinted fills. Preserve the focus ring and disabled state. This applies to buttons rendered as links too.
