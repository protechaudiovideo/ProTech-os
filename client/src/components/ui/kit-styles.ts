// The shared looks of the kit (docs/design-system/README.md "Controls"): one place for the classes that several
// components must share so that a menu, a select list and a popover, or a dialog, an alert and a sheet, look the
// same in every app. Change a look here, not in one component.
//
// Apple-like and small: 14px text, 16px icons at a 1.75 stroke, hairline separators, concentric corners
// (a 12px surface with 4px padding holds 8px rows).

/** Every field: Input, Textarea and the Select trigger (and native fields, styles/kit-base.css). 36px tall, 12px
 *  corners, the 3:1 control-border edge, a brand edge with a soft 3px halo on focus. */
export const fieldClass =
  'rounded-lg border border-input bg-transparent text-base md:text-sm placeholder:text-muted-foreground transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50';

/** Choice controls share a keyboard focus cue without changing their shape. */
export const choiceClass =
  'shrink-0 cursor-pointer transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50';

/** The floating surface of a dropdown menu, a select list and a popover: a
 *  solid surface with a hairline edge and one soft shadow. */
export const menuSurfaceClass =
  'max-md:max-w-[calc(100vw-1rem)] [overflow-wrap:anywhere] rounded-lg border border-line bg-popover text-popover-foreground shadow-lg outline-none';

/** A row in a menu or a select list: 14px text, 16px icons in the text colour, 8px corners, a soft brand highlight. */
export const menuItemClass =
  'relative flex min-w-0 cursor-pointer select-none items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[14px] leading-5 outline-none transition-colors focus:bg-accent focus:text-accent-foreground focus-visible:outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground data-[state=indeterminate]:bg-accent data-[state=indeterminate]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&>svg]:size-4 [&>svg[class*="mr-"]]:mr-0';

/** A small grey heading over a group of menu rows. */
export const menuLabelClass = 'px-2.5 pb-1 pt-1.5 text-[12px] font-medium leading-4 text-muted-foreground';

/** The hairline between groups of menu rows. */
export const menuSeparatorClass = '-mx-1 my-1 h-px bg-line';

/** The pane of a dialog, an alert and a sheet: the surface colour, 16px corners. */
// Keep a long filename or nowrap control from sizing the whole grid to its intrinsic width.
export const paneClass = 'grid-cols-1 min-w-0 [overflow-wrap:anywhere] [&>*]:min-w-0 border border-line bg-surface text-ink shadow-lg';

/** Header of a dialog, an alert, a sheet and a drawer: left aligned, title over one line of context. */
export const paneHeaderClass = 'flex flex-col gap-1 text-left';

/** Title of a dialog, an alert, a sheet and a drawer: 17px semibold (the iOS title size). */
export const paneTitleClass = 'text-[17px] font-semibold leading-[22px] tracking-[-0.01em] text-foreground';

/** The context line under the title. */
export const paneDescriptionClass = 'text-[14px] leading-5 text-muted-foreground';

/** The buttons of a dialog, an alert, a sheet and a drawer. Phones: stacked full width, the confirming (primary)
 *  button last, nearest the thumb, 40px tall. Wider screens: one row at the right, primary on the right. Keep the
 *  order Cancel, then the action, at every call site. */
export const paneFooterClass =
  'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end max-sm:[&>*]:w-full max-sm:[&>button]:min-h-10 max-sm:[&>button]:h-auto max-sm:[&>button]:whitespace-normal';

/** The round grey close button in the corner of a dialog and a sheet (iOS's). */
export const paneCloseClass =
  'absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none [&_svg]:size-3.5';
