import { useLayoutEffect, type ReactNode } from 'react';
import { FROSTED, GlassSurfaceProvider } from '@/components/liquid-glass/glass-surface';
import { GlassLayer, useGlassHost } from './glass';
import './design-surface.css';
import './clear-control.css';

// Keep the material tokens on the document so portalled tools and the drawer
// use the same values as the shell. No extra layout box around the application.
export function DesignSurfaceProvider({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--glass-frost', FROSTED.frost + 'px');
    root.style.setProperty('--glass-day', String(FROSTED.light.saturation));
    root.style.setProperty('--glass-night', String(FROSTED.dark.saturation));
    try {
      root.toggleAttribute('data-solid-surfaces', localStorage.getItem('protech-glass') === 'off');
    } catch {
      // Private browsing can disable storage. System media preferences still apply.
    }
  }, []);
  return <GlassSurfaceProvider surface="hybrid">{children}</GlassSurfaceProvider>;
}

// The field alone owns the lens. Actions, results and the space below it
// remain independent, including when the keyboard moves the phone dock.
export function SearchSurface({ children, sidebar = false, variant, className }: { children: ReactNode; sidebar?: boolean; variant?: "crm" | "inline"; className?: string }) {
  const host = useGlassHost<HTMLDivElement>(true);
  return (
    <div ref={host.ref} data-design-search={variant ?? (sidebar ? 'global' : 'page')}
      data-glass-host={host.on ? '' : undefined} className={className ?? (sidebar ? 'relative' : 'pilot-search')}>
      {host.on && <GlassLayer material="clear" swell={false} pull={false}
        disabled={host.covered} backdrop={variant ? undefined : sidebar ? '[data-sidebar-search-area]' : '[data-slot="sidebar-inset"]'} />}
      {children}
    </div>
  );
}
