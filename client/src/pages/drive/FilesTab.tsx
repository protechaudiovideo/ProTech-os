// The Files tab on a customer's and a job's page (docs/features/files.md, FIL-050): the same browser as the Files
// module, starting in that customer's or job's folder (made the first time it is opened).
import { useState } from 'react';
import { Link } from 'wouter';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DriveBrowser, pathFor } from './DriveBrowser';

export default function FilesTab({ at }: { at: `customer:${string}` | `job:${string}` }) {
  const [here, setHere] = useState<string>(at);
  return (
    <DriveBrowser
      at={here}
      rootAt={at}
      onNavigate={setHere}
      toolbarExtra={<Button variant="ghost" asChild><Link href={pathFor(here)} data-testid="link-open-in-files"><ExternalLink /> <span className="hidden sm:inline">Open in Files</span></Link></Button>}
    />
  );
}
