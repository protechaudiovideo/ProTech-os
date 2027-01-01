import { Button } from '@/components/ui/button';
import { Component, type ReactNode } from 'react';
import { reportPageFailure } from '@/lib/page-version';
import { useLocation } from 'wouter';

type Props = { path: string; children: ReactNode; inShell?: boolean };
type State = { updated?: boolean; failed: boolean; asset: boolean; path: string };

// Suspense handles downloads in progress. A rejected import (including a missing
// stylesheet) must reach a boundary. Never reload automatically over a draft.
class RecoveryBoundary extends Component<Props, State> {
  state: State = { path: this.props.path, failed: false, asset: false };

  static getDerivedStateFromProps(props: Props, state: State) {
    // A key on every route would also remount healthy editors and nested routers.
    return props.path !== state.path ? { path: props.path, updated: false, failed: false, asset: false } : null;
  }

  static getDerivedStateFromError(error: unknown) {
    const asset = error instanceof Error && /dynamically imported module|importing a module script|module script failed|preload CSS|chunkloaderror|loading chunk/i.test(error.message);
    return { failed: true, asset };
  }

  componentDidCatch() {
    const { path, asset } = this.state;
    void reportPageFailure(path, asset).then(version => {
      if (version === 'changed' && this.state.path === path) this.setState({ updated: true });
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const newer = this.state.asset && this.state.updated;
    return (
      <section role="alert" data-testid="page-recovery" className="mx-auto my-8 max-w-md space-y-3 rounded-2xl border border-line bg-surface p-5 text-foreground">
        <h1 className="text-lg font-semibold">{newer ? 'A newer version is available' : this.state.asset ? 'This page couldn’t download' : 'This page couldn’t open'}</h1>
        <p className="text-sm text-muted-foreground">
          {this.state.asset && !newer && 'Check your connection. '}
          Try a new tab without interrupting your work here. Reloading this tab may discard unsaved changes.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild><a href={window.location.href} target="_blank" rel="noopener noreferrer">Open in new tab</a></Button>
          <Button type="button" variant="outline" onClick={() => {
            if (window.confirm('Reload this tab? Unsaved changes could be lost.')) window.location.reload();
          }}>Reload page</Button>
          {window.history.length > 1 && <Button type="button" variant="ghost" onClick={() => window.history.back()}>Back</Button>}
        </div>
      </section>
    );
  }
}

export function PageRecovery({ children, inShell }: { children: ReactNode; inShell?: boolean }) {
  const [path] = useLocation();
  return <RecoveryBoundary path={path} inShell={inShell}>{children}</RecoveryBoundary>;
}
