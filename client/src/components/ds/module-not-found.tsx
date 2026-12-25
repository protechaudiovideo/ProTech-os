import { FileQuestion } from 'lucide-react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { EmptyState } from './empty-state';

// Each app mounts under its own Wouter base, so "/" always opens that app's home.
export function ModuleNotFound({ appName }: { appName: string }) {
  return (
    <EmptyState
      className="mx-auto w-full max-w-md"
      icon={FileQuestion}
      titleAs="h1"
      title="404 Page Not Found"
      description="This page may have moved or the link may be out of date."
      action={<Button asChild><Link href="/">Go to {appName}</Link></Button>}
    />
  );
}
