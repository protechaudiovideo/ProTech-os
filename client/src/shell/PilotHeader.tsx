import { SearchSurface } from '@/components/ui/design-surface';
import { useSectionAnchor } from './use-section-anchor';
import { createContext, Fragment, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import {
  AudioLines, BookOpen, Boxes, Calculator, Check, ChevronDown, ClipboardCheck, ClipboardList,
  CreditCard, FileText, FolderKanban, LayoutDashboard, Library, Mic, PackageCheck, Plug,
  ReceiptText, Search, Settings, Target, TrendingDown, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { Me } from '@/lib/types';
import { AppBackButton } from './AppBack';
import './pilot.css';

type Section = [name: string, path: string, icon: LucideIcon, divider?: boolean];
const apps = {
  staging: ['Inventory', 'Staging', 3],
  opportunities: ['Proposals', 'Opportunities', 4],
  invoices: ['Finance', 'Invoices', 4],
} as const;
type Kind = keyof typeof apps;

export function pilotPage(path: string, search: string): Kind | null {
  switch (path.replace(/\/$/, '')) {
    case '/inventory/staging': return new URLSearchParams(search).get('projectId') ? null : 'staging';
    case '/proposals/opportunities': return 'opportunities';
    case '/invoices': return 'invoices';
    default: return null;
  }
}

const sections: Record<Kind, Section[]> = {
  staging: [
    ['Inventory', '/inventory/inventory', Boxes], ['Low stock', '/inventory/low-stock', TrendingDown],
    ['Staging', '/inventory/staging', PackageCheck], ['Project reservations', '/inventory/reservations', ClipboardList],
    ['Search', '/inventory', Search], ['Logs', '/inventory/logs', FileText], ['Settings', '/inventory/settings', Settings, true],
  ],
  opportunities: [
    ['Overview', '/proposals/overview', LayoutDashboard], ['Opportunities', '/proposals/opportunities', Target],
    ['Projects', '/proposals/projects', FolderKanban], ['Clients', '/proposals/clients', Users, true],
    ['Consultations', '/proposals/consultations', AudioLines], ['Engineering', '/proposals/engineering', ClipboardCheck],
    ['Studio', '/proposals/studio', Mic], ['Catalog', '/proposals/catalog', BookOpen, true],
    ['Rates, payments & plans', '/proposals/library', Library], ['Payments', '/proposals/payments', CreditCard, true],
    ['Accounting', '/proposals/accounting', Calculator], ['Agent connections', '/proposals/agents', Plug, true],
    ['Settings', '/proposals/settings', Settings],
  ],
  invoices: [
    ['Invoices', '/invoices', ReceiptText], ['Payments', '/payments', CreditCard],
    ['Accounting', '/accounting', BookOpen], ['Account balances', '/balances', Wallet],
  ],
};

// Nested apps use their own query clients. Resolve both sets of links with the shell session.
export const PilotUser = createContext<Me | null>(null);
function useSections(kind: Kind) {
  const user = useContext(PilotUser);
  const access = user?.access.proposals;
  return sections[kind].filter(([, path]) => {
    if (path === '/balances') return (user?.access.balances ?? 'none') !== 'none';
    if (path === '/proposals/consultations' || path === '/proposals/engineering') return access === 'edit' || access === 'manage';
    return true;
  });
}

function SectionMenu({ items, title }: { items: Section[]; title?: string }) {
  const anchor = useSectionAnchor();
  return (
    <DropdownMenu onOpenChange={title ? anchor.onOpenChange : undefined}>
      <DropdownMenuTrigger ref={anchor.trigger} className="pilot-trigger" data-testid={title ? 'section-picker' : 'section-more'}>
        {title || 'More'}<ChevronDown size={title ? 18 : 14} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="pilot-menu" {...(title && anchor.placement)}>
        {items.map(([label, path, Icon, divider], index) => (
          <Fragment key={path}>
            {divider && index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem asChild>
              <Link href={'~' + path} aria-current={label === title ? 'page' : undefined}>
                <Icon aria-hidden />{label}{label === title && <Check className="ml-auto" aria-hidden />}
              </Link>
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PilotSections({ kind }: { kind: Kind }) {
  const [app, title, count] = apps[kind];
  const items = useSections(kind);
  return <>
    <span className="pilot-app" data-testid="text-app-title">{app}</span>
    <nav className="pilot-sections" aria-label={app + ' sections'}>
      {items.slice(0, count).map(([label, path]) => (
        <Link key={path} href={'~' + path} aria-current={label === title ? 'page' : undefined}>{label}</Link>
      ))}
      {items.length > count && <SectionMenu items={items.slice(count)} />}
    </nav>
  </>;
}

// The shell owns positioning. Each page keeps its own search, filters and permissions.
export const PilotSlot = createContext<HTMLDivElement | null>(null);
export function PilotHeader({ kind, search, action, secondaryAction, filters, more }: {
  kind: Kind; search: ReactNode; action?: ReactNode; secondaryAction?: ReactNode; filters?: ReactNode; more?: ReactNode;
}) {
  const slot = useContext(PilotSlot);
  const items = useSections(kind);
  const title = apps[kind][1];
  const row = (
    <div className="pilot-row" data-testid="pilot-header">
      <AppBackButton />
      <h1 aria-label={title}><span data-testid="text-page-title">{title}</span><SectionMenu title={title} items={items} /></h1>
      <div className="pilot-dock">
        {secondaryAction && <div className="pilot-action empty:hidden! md:order-none!">{secondaryAction}</div>}
        <SearchSurface>{search}</SearchSurface>
        {action && <div className="pilot-action">{action}</div>}
      </div>
      {filters && <div className="pilot-filter">{filters}</div>}
      {more && <div className="pilot-more">{more}</div>}
    </div>
  );
  return slot ? createPortal(row, slot) : row;
}
