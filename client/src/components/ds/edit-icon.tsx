import { Pencil, type LucideProps } from 'lucide-react';

// Inline edit and rename actions. Keep the button's hit area and accessible name
// on the parent. Badges and menu rows otherwise apply different sizes to SVGs.
export function EditIcon({ className, ...props }: Pick<LucideProps, 'className' | 'aria-hidden'>) {
  return (
    <Pencil
      aria-hidden="true"
      {...props}
      strokeWidth={1.75}
      style={{ width: 16, height: 16, flexShrink: 0 }}
      className={className}
    />
  );
}
