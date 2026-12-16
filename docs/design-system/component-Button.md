# Button

Buttons start an action; there is exactly one primary button per screen or sheet.

- **Primary** (`brand` fill, `on-brand` text): the one thing this screen is for (Complete visit, Send proposal, Mark delivered). On phones it is full width at the top of the content, with a square secondary "…" button beside it for everything else (Jobber's pattern).
- **Secondary** (`brand-soft` fill, `brand-ink` text, no outline, as in Apple's apps): other actions that sit next to the primary, and the square "…" button.
- **Ghost** (`brand` text): low-weight actions such as "View all" in a section header.
- **Danger** (`danger-soft` fill, `danger` text): delete, void, cancel. Always behind a confirm sheet that names what is lost.
- Labels are 16px semibold in the system font, corners `radius-md` (12px). Height is the `tap` token (44px); the small size (36px) is for dense desktop toolbars only.
- Labels are verbs in sentence case: "Add package", never "ADD" or "Submit".
- While working, the label changes ("Saving…") and the button is disabled; never a spinner alone.
- **Glass (D-46).** Primary, secondary, neutral (outline) and danger buttons of the default and large sizes are tinted Liquid Glass in their own fill: they swell under the pointer and grow when pressed. Ghost and link buttons, the small and icon sizes, and every button inside a table row or a list row stay plain. `glass={false}` keeps one button plain. Without WebGL2 a button keeps the look above. On touch screens a glass button is at least 44px tall.
