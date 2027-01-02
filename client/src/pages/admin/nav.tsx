// The desktop Settings sidebar already lists the current group's destinations.
import { useIsPhone } from '@/components/ds/use-phone';
import { useAuth } from '@/hooks/use-auth';
import { useSearch } from 'wouter';
import { Activity, Camera, DatabaseZap, KeyRound, ListChecks, MessageSquarePlus, Plug, Scale, Settings, Shield, Users, Workflow } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

// Settings links place the requested section first, including after an async load.
// Keep the remaining sections and their editor state available on the same page.
export function useSettingsOrder() {
  const section = new URLSearchParams(useSearch()).get('section');
  return (a: string, b: string) => Number(b === section) - Number(a === section);
}

export function AdminNav() {
  const { user } = useAuth();
  if (!useIsPhone()) return null;
  return (
    <ModuleTabs
      bleed
      label="Admin sections"
      fixedPhoneTabs={3}
      tabs={[
        { href: '/settings', label: 'Settings', icon: Settings, testId: 'tab-admin-settings' },
        { href: '/admin/users', label: 'Users', icon: Users, testId: 'tab-admin-users' },
        { href: '/admin/roles', label: 'Roles', icon: Shield, testId: 'tab-admin-roles' },
        { href: '/admin/tokens', label: 'Bot tokens', group: 'People and access', icon: KeyRound, testId: 'tab-admin-tokens' },
        { href: '/admin/feedback', label: 'Feedback', group: 'People and access', icon: MessageSquarePlus, testId: 'tab-admin-feedback', hidden: !user?.isAdmin },
        { href: '/job-settings', label: 'Job settings', group: 'Jobs and materials', icon: ListChecks, testId: 'tab-admin-jobs', hidden: (user?.access.crm ?? 'none') === 'none' },
        { href: '/admin/business-rules', label: 'Business rules', group: 'Company defaults', icon: Scale, testId: 'tab-admin-business-rules' },
        { href: '/admin/automations', label: 'Automations', group: 'Company defaults', icon: Workflow, testId: 'tab-admin-automations' },
        { href: '/admin/integrations', label: 'Integrations', group: 'Integrations and devices', icon: Plug, testId: 'tab-admin-integrations' },
      ]}
      more={[
        { href: '/admin/health', label: 'Integration Health', group: 'Integrations and devices', icon: Activity, testId: 'tab-admin-health' },
        { href: '/admin/vendor-credentials', label: 'Vendor credentials', group: 'Integrations and devices', icon: KeyRound, testId: 'tab-admin-vendors' },
        { href: '/admin/data-move', label: 'Data move', group: 'Maintenance', icon: DatabaseZap, testId: 'tab-admin-data-move', active: 'exact' },
        { href: '/admin/data-move/companycam', label: 'Photo archive', group: 'Maintenance', icon: Camera, testId: 'tab-datamove-companycam' },
      ]}
      moreLabel="More"
    />
  );
}
