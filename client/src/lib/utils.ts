import { extendTailwindMerge } from 'tailwind-merge';

import { clsx, type ClassValue } from 'clsx';

// The design system's type styles (index.css: text-display … text-label) are font sizes. Without this, tailwind-merge
// reads them as text colours and drops one when it sits next to a colour such as text-ink (D-45).
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['display', 'title', 'heading', 'body', 'body-strong', 'small', 'label'] }],
      // The design system's shadows (shadow-card, shadow-sheet) are shadows, so a call site's shadow-none replaces them.
      shadow: [{ shadow: ['card', 'sheet'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
