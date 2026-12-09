// Rack Builder's own top bar becomes section tabs inside the ProTech OS shell. ProTech OS's sidebar, user
// menu, sign-out and theme switch replace the app's Clerk account menu (RCK-008, D-07); the sections, their
// order and the phone menu stay. The app's "Team" page is replaced by ProTech OS user admin.
import type { ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { Menu } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { cn } from '@/lib/utils';

export function navItems(isAdmin: boolean) {
  return [
    { href: '/editor', label: 'Editor' },
    { href: '/projects', label: 'Projects' },
    { href: '/library', label: 'Library' },
    { href: '/standards', label: 'Standards' },
    { href: '/arrange', label: 'Arrange' },
    { href: '/requests', label: 'Requests' },
    ...(isAdmin ? [{ href: '/alerts', label: 'Alerts' }] : []),
  ];
}

export function NavLinks({ compact }: { compact?: boolean }) {
  const me = useMe();
  const [loc] = useLocation();
  return (
    <nav className="flex items-center gap-0.5 seg" aria-label="Rack Builder sections">
      {navItems(me.role === 'admin').map((n) => (
        <Link
          key={n.href}
          href={n.href}
          className={cn(
            'nav-pill font-medium whitespace-nowrap',
            compact ? 'h-7 px-2 xl:px-2.5 text-[12.5px] inline-flex items-center' : 'h-8 px-2.5 text-[13px] inline-flex items-center',
            (loc === n.href || (n.href !== '/editor' && loc.startsWith(`${n.href}/`))) ? 'nav-pill-active' : 'text-muted-foreground hover:text-foreground hover:bg-card/60',
          )}
          data-testid={`link-nav-${n.label.toLowerCase()}`}
        >
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

/** The app's account corner: now just the Rack Builder role and, on phones, the section menu. */
export function AccountMenu() {
  const [loc] = useLocation();
  const me = useMe();
  return (
    <span className="flex items-center gap-1">
      <MobileNavMenu loc={loc} isAdmin={me.role === 'admin'} />
      <span className="hidden md:inline-flex h-7 px-2 items-center rounded-md text-[10px] uppercase tracking-wider font-semibold text-muted-foreground" title={me.email} data-testid="text-rackbuilder-role">{me.role}</span>
    </span>
  );
}

function MobileNavMenu({ loc, isAdmin }: { loc: string; isAdmin: boolean }) {
  const [, setLocation] = useLocation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="md:hidden h-10 px-2.5 inline-flex items-center gap-1.5 rounded-md hover:bg-muted text-[13px] font-medium" aria-label="Open navigation" data-testid="button-mobile-nav">
        <Menu className="h-4 w-4" /> Menu
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {navItems(isAdmin).map((n) => (
          <DropdownMenuItem key={n.href} className={cn('min-h-11 text-[15px]', loc === n.href && 'font-semibold text-primary')} onClick={() => setLocation(n.href)} data-testid={`menu-nav-${n.label.toLowerCase()}`}>{n.label}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-5 flex items-center gap-3 min-w-0">
        <div className="hidden md:block min-w-0 overflow-x-auto no-scrollbar"><NavLinks /></div>
        <div className="ml-auto shrink-0"><AccountMenu /></div>
      </div>
      <div className="app-main min-w-0 pb-[calc(24px+env(safe-area-inset-bottom))] max-w-[1280px] mx-auto fade-up">{children}</div>
    </div>
  );
}
