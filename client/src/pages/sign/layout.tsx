// Sign's own navigation (Overview, Documents, Templates, Contacts, Settings) as the shared module tabs inside the
// ProTech OS shell, which replaces the Sign app's sidebar and sign-in. Settings sits in the ⋯ menu (plan 5.11).
import type { ReactNode } from 'react';
import { FileText, LayoutDashboard, LayoutTemplate, Settings, Users } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

export function SignLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ModuleTabs
        bleed
        label="Sign sections"
        tabs={[
          { href: '/sign', label: 'Overview', icon: LayoutDashboard, active: 'exact', testId: 'link-nav-overview' },
          { href: '/sign/documents', label: 'Documents', icon: FileText, testId: 'link-nav-documents' },
          { href: '/sign/templates', label: 'Templates', icon: LayoutTemplate, testId: 'link-nav-templates' },
          { href: '/sign/contacts', label: 'Contacts', icon: Users, testId: 'link-nav-contacts' },
          { href: '/sign/settings', label: 'Settings', icon: Settings, testId: 'link-nav-settings' },
        ]}
      />
      <div className="mx-auto max-w-6xl">{children}</div>
    </>
  );
}
