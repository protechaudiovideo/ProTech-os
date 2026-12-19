// The kinds of data move (Admin → Data move): the Replit apps' copy and the CompanyCam photo move. (The D-Tools
// move-out tab was removed in D-51.)
import { Camera, DatabaseZap } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

export function DataMoveTabs() {
  return (
    <ModuleTabs
      label="Data move"
      tabs={[
        { href: '/admin/data-move', label: 'Replit apps', icon: DatabaseZap, active: 'exact', testId: 'tab-datamove-replit' },
        { href: '/admin/data-move/companycam', label: 'Photo archive', icon: Camera, testId: 'tab-datamove-companycam' },
      ]}
    />
  );
}
