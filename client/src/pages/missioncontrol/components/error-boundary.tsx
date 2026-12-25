import { Button } from '@/components/ui/button';
// Mission Control: the app's `src/components/error-boundary.tsx` (MC-047): a crash shows a fallback instead of a blank
// screen and clears when the route changes. ProTech OS change: the fallback uses ProTech OS colours.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Changing this clears a caught error. Pass the route to recover on navigation. */
  resetKey?: unknown;
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === 'string') return new Error(value);
  try {
    return new Error(JSON.stringify(value));
  } catch {
    return new Error(String(value));
  }
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: toError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('ErrorBoundary caught an error:', toError(error), info.componentStack);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error !== null && prev.resetKey !== this.props.resetKey) this.resetError();
  }

  resetError = (): void => this.setState({ error: null });

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div className="flex min-h-[60dvh] w-full items-center justify-center p-6" data-testid="mc-error-fallback">
        <div className="w-full max-w-lg text-center">
          <h1 className="text-xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted-foreground">This part of the app hit an error. The rest of the app is still running.</p>
          {/* Dev only: messages can carry API responses and other internals. */}
          {import.meta.env.DEV ? (
            <pre className="mt-4 overflow-x-auto rounded bg-muted p-3 text-left text-xs">{error.message || String(error)}</pre>
          ) : null}
          <Button type="button" onClick={this.resetError} className="mt-4" data-testid="button-error-retry">
            Try again
          </Button>
        </div>
      </div>
    );
  }
}
