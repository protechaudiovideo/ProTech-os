import { extendTailwindMerge } from 'tailwind-merge';

import { clsx, type ClassValue } from 'clsx';

// The design system's type styles (index.css: text-display … text-label) are font sizes. Without this, tailwind-merge
// reads them as text colours and drops one when it sits next to a colour such as text-ink (D-45).
const twMerge = extendTailwindMerge({
  extend: {
    // A caller's h-*, min-h-* and rounded-* variants must replace kit defaults.
    theme: {
      spacing: ['control-compact', 'control-standard', 'control-prominent', 'control-row', 'control-action', 'bar', 'icon', 'icon-edit', 'icon-tool'],
      radius: ['chip', 'choice', 'menu-item', 'surface', 'menu', 'pane', 'pill'],
    },
    classGroups: {
      'font-size': [{ text: ['control', 'row', 'pane-title', 'display-compact', 'display', 'title', 'heading', 'body', 'body-strong', 'small', 'label'] }],
      // The design system's shadows (shadow-card, shadow-sheet) are shadows, so a call site's shadow-none replaces them.
      shadow: [{ shadow: ['card', 'sheet'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
