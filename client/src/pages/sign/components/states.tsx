import type { ReactNode } from "react";
import { AlertCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/pages/sign/lib/helpers";
import { PageHeader as SharedPageHeader } from '@/components/page-chrome';

/** Sign's pages use the shared ProTech OS page title (plan 5.11); the old eyebrow is no longer shown. */
export function PageHeader({ title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return <SharedPageHeader title={title} description={description} actions={actions} />;
}

export function ErrorState({ error, onRetry, title = "We couldn't load this." }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed bg-card px-6 py-14 text-center" data-testid="state-error">
      <AlertCircle className="h-6 w-6 text-destructive" />
      <p className="mt-3 font-medium">{title}</p>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">{errorMessage(error)}</p>
      {onRetry && <Button variant="outline" size="sm" className="mt-5 gap-2" onClick={onRetry} data-testid="button-retry"><RotateCw className="h-3.5 w-3.5" />Try again</Button>}
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed bg-card/60 px-6 py-16 text-center" data-testid="state-empty">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-secondary text-primary">{icon}</div>
      <p className="mt-4 font-heading text-lg font-semibold">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
