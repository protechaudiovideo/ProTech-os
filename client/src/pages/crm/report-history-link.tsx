import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';

export function ReportHistoryLink(scope: { jobId: string } | { customerId: string }) {
  const { user } = useAuth();
  const { data } = useQuery<{ features: { reports: boolean } }>({
    queryKey: ['/api/projects/settings/features'], enabled: (user?.access.projects ?? 'none') !== 'none',
  });
  if (!data?.features?.reports || (user?.access.projects ?? 'none') === 'none') return null;
  return <Button asChild size="sm" tone="brand" variant="ghost">
    <Link href={'/jobs/field-reports?' + new URLSearchParams(scope)} data-testid="field-report-history">
      {'jobId' in scope ? 'Report history' : 'Reports'}
    </Link>
  </Button>;
}
