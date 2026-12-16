// The ProTech logo, with a light-on-dark version for dark mode (no white box behind it).
import { cn } from '@/lib/utils';

export function BrandLogo({ className }: { className?: string }) {
  return (
    <>
      <img src="/brand/protech-logo-trim.png" alt="ProTech Audio & Video" className={cn('w-auto dark:hidden', className)} />
      <img src="/brand/protech-logo-trim-dark.png" alt="ProTech Audio & Video" className={cn('hidden w-auto dark:block', className)} />
    </>
  );
}
