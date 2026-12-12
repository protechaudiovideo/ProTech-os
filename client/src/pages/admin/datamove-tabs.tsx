// The two kinds of data move (Admin → Data move): the Replit apps' copy, and the D-Tools move-out (D-43).
import { DatabaseZap, Waypoints } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

export function DataMoveTabs() {
  return (
    <ModuleTabs
      label="Data move"
      tabs={[
        { href: '/admin/data-move', label: 'Replit apps', icon: DatabaseZap, active: 'exact', testId: 'tab-datamove-replit' },
        { href: '/admin/data-move/dtools', label: 'D-Tools move-out', icon: Waypoints, testId: 'tab-datamove-dtools' },
      ]}
    />
  );
}
