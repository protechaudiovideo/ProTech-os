// Sign's own navigation (Overview, Documents, Templates, Contacts, Settings), shown as tabs inside
// the ProTech OS shell, which replaces the Sign app's sidebar and sign-in.
import type { ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { FileText, LayoutDashboard, LayoutTemplate, Settings, Users } from 'lucide-react';
import { cn } from '@/lib/utils';

const NAV = [
  { href: '/sign', label: 'Overview', icon: LayoutDashboard },
  { href: '/sign/documents', label: 'Documents', icon: FileText },
  { href: '/sign/templates', label: 'Templates', icon: LayoutTemplate },
  { href: '/sign/contacts', label: 'Contacts', icon: Users },
  { href: '/sign/settings', label: 'Settings', icon: Settings },
];

export function SignLayout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const active = (href: string) => (href === '/sign' ? location === '/sign' : location === href || location.startsWith(href + '/'));
  return (
    <div className="mx-auto max-w-6xl">
      <nav className="-mx-1 mb-6 flex gap-1 overflow-x-auto border-b pb-px" aria-label="Sign sections">
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            className={cn('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', active(n.href) ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
            data-testid={`link-nav-${n.label.toLowerCase()}`}
          >
            <n.icon className="h-4 w-4" />{n.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
