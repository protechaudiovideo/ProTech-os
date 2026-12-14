// The icon key (/layout/icons): every ProTech device icon with its full name, by category, as it prints on plans.
// Technicians use it on site to read a plan.
import { ListGroup, ListRow } from '@/components/ds';
import { PageHeader } from '@/components/page-chrome';
import { CATEGORIES, DEVICES } from '@shared/layout/devices';
import { IconPreview } from './Prims';
import { LayoutNav } from './common';

export default function IconsPage() {
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Layout" description="What each icon on a design plan means." />
      <LayoutNav />
      <div className="grid gap-x-6 md:grid-cols-2">
        {CATEGORIES.map((cat) => {
          const items = DEVICES.filter((d) => d.category === cat);
          if (!items.length) return null;
          return (
            <ListGroup key={cat} title={cat} testId={`icons-${cat}`}>
              {items.map((d) => (
                <ListRow key={d.type} title={d.name} meta={d.code ? `Marked ${d.code}` : undefined}
                  lead={<span className="flex size-9 shrink-0 items-center justify-center"><IconPreview def={d} size={30} /></span>} testId={`icon-${d.type}`} />
              ))}
            </ListGroup>
          );
        })}
      </div>
    </div>
  );
}
