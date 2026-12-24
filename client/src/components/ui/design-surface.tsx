import { useLayoutEffect, type ReactNode } from 'react';
import { FROSTED, GlassSurfaceProvider } from '@/components/liquid-glass/glass-surface';
import { GlassLayer, useGlassHost } from './glass';
import './design-surface.css';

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
export function SearchSurface({ children, sidebar = false }: { children: ReactNode; sidebar?: boolean }) {
  const host = useGlassHost<HTMLDivElement>(true);
  return (
    <div ref={host.ref} data-design-search={sidebar ? 'global' : 'page'}
      data-glass-host={host.on ? '' : undefined} className={sidebar ? 'relative' : 'pilot-search'}>
      {children}
      {host.on && <GlassLayer surface="hybrid" material="clear" swell={false} pull={false}
        disabled={host.covered} backdrop={sidebar ? '[data-sidebar-search-area]' : '[data-slot="sidebar-inset"]'} />}
    </div>
  );
}
