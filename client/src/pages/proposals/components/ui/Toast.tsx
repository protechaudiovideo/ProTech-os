import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface ToastInput {
  kind?: 'info' | 'success' | 'error';
  message: string;
  action?: { label: string; onClick: () => void };
  timeoutMs?: number;
}
interface ToastItem extends ToastInput {
  id: number;
}

const Ctx = createContext<{ show: (t: ToastInput) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback(
    (t: ToastInput) => {
      const id = ++seq.current;
      setItems((xs) => [...xs.slice(-3), { ...t, id }]);
      setTimeout(() => dismiss(id), t.timeoutMs ?? (t.kind === 'error' ? 9000 : 4500));
    },
    [dismiss],
  );
  const value = useMemo(() => ({ show }), [show]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="region" aria-label="Notifications">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.kind === 'error' ? <AlertTriangle size={18} aria-hidden /> : t.kind === 'success' ? <CheckCircle2 size={18} aria-hidden /> : <Info size={18} aria-hidden />}
            <span className="grow">{t.message}</span>
            {t.action && (
              <Button
                type="button"
                variant="outline"
                size="inline"
                inset="compact"
                className="col-start-2 row-start-2 justify-self-start"
                onClick={() => {
                  t.action!.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </Button>
            )}
            <Button type="button" variant="ghost" size="inline" className="col-start-3 row-start-1 p-0.5"
              aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
              <X aria-hidden />
            </Button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useToast outside ToastProvider');
  return v;
}
