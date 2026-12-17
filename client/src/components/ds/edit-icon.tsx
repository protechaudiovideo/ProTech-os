import type { SVGProps } from 'react';

// Inline edit and rename actions. Keep the button's hit area and accessible name
// on the parent. Badges and menu rows otherwise apply different sizes to SVGs.
export function EditIcon(props: Pick<SVGProps<SVGSVGElement>, 'className' | 'aria-hidden'>) {
  return (
    <svg
      aria-hidden="true"
      {...props}
      viewBox="0 0 24 24"
      style={{ width: 12, height: 12, flexShrink: 0 }}
    >
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
        fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M17.8 1.9a3 3 0 0 1 4.3 4.3l-9.4 9.4a2 2 0 0 1-.9.5l-3.6.9a1 1 0 0 1-1.2-1.2l.9-3.6a2 2 0 0 1 .5-.9Z"
        fill="currentColor" />
    </svg>
  );
}
