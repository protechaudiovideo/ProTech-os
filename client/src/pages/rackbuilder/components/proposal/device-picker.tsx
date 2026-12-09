import { useMemo } from 'react';
import type { Device } from '@/pages/rackbuilder/api';
import { cn } from '@/lib/utils';

/** Native, touch-friendly catalog picker grouped by manufacturer. Unknown RU is labelled so users know it will not place. */
export function DevicePicker({ devices, value, onChange, disabled, testId, className }: { devices: Device[]; value: string | null; onChange: (id: string | null) => void; disabled?: boolean; testId: string; className?: string }) {
  const groups = useMemo(() => {
    const m = new Map<string, Device[]>();
    for (const d of devices) {
      if (d.archived) continue;
      const k = d.manufacturer || 'Other';
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [devices]);
  return (
    <select
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
      disabled={disabled}
      className={cn('w-full h-8 rounded-[8px] border border-input bg-card px-2 text-[12.5px] min-w-0', !value && 'text-muted-foreground', className)}
      aria-label="Library match"
      data-testid={testId}
    >
      <option value="">No match</option>
      {groups.map(([mfr, list]) => (
        <optgroup key={mfr} label={mfr}>
          {list.map((d) => <option key={d.id} value={d.id}>{d.model}{d.ru == null ? ' (RU unknown)' : ` · ${d.ru}U`}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
