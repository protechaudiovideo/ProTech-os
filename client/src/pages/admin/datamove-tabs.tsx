// The kinds of data move (Admin → Data move): the Replit apps' copy, the D-Tools move-out (D-43), and the CompanyCam
// photo move.
import { Camera, DatabaseZap, Waypoints } from 'lucide-react';
import { ModuleTabs } from '@/components/page-chrome';

export function DataMoveTabs() {
  return (
    <ModuleTabs
      label="Data move"
      tabs={[
        { href: '/admin/data-move', label: 'Replit apps', icon: DatabaseZap, active: 'exact', testId: 'tab-datamove-replit' },
        { href: '/admin/data-move/dtools', label: 'D-Tools move-out', icon: Waypoints, testId: 'tab-datamove-dtools' },
        { href: '/admin/data-move/companycam', label: 'CompanyCam', icon: Camera, testId: 'tab-datamove-companycam' },
      ]}
    />
  );
}
