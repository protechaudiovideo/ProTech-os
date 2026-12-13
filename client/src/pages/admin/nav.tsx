// Admin's section tabs (plan 5.11): the same module tabs as every other module, above each admin page's title.
import { DatabaseZap, KeyRound, Plug, Scale, Shield, Users, Workflow } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

export function AdminNav() {
  return (
    <ModuleTabs
      bleed
      label="Admin sections"
      tabs={[
        { href: '/admin/users', label: 'Users', icon: Users, testId: 'tab-admin-users' },
        { href: '/admin/roles', label: 'Roles', icon: Shield, testId: 'tab-admin-roles' },
        { href: '/admin/tokens', label: 'Bot tokens', icon: KeyRound, testId: 'tab-admin-tokens' },
        { href: '/admin/data-move', label: 'Data move', icon: DatabaseZap, testId: 'tab-admin-data-move' },
        { href: '/admin/business-rules', label: 'Business rules', icon: Scale, testId: 'tab-admin-business-rules' },
        { href: '/admin/automations', label: 'Automations', icon: Workflow, testId: 'tab-admin-automations' },
        { href: '/admin/integrations', label: 'Integrations', icon: Plug, testId: 'tab-admin-integrations' },
      ]}
    />
  );
}
