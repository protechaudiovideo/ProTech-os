import { useLayoutEffect, type ReactNode } from 'react';
import { FROSTED, GlassSurfaceProvider } from '@/components/liquid-glass/glass-surface';
import { GlassLayer, GlassPreference, useGlassHost, useSolidSurfaces } from './glass';
import './design-surface.css';
import './clear-control.css';

// WebKit can stop when the caret is visible even though the bottom of the
// field is still clipped. Let Tab choose the next field first. Nearest scroll
// keeps a visible field in place, including inside a portalled dialog.
function useFieldTabVisibility() {
  useLayoutEffect(() => {
    let frame = 0;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab' || event.ctrlKey || event.metaKey) return;
      const from = document.activeElement;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        if (from === field || !field?.matches(':is(input, textarea, select).kit-field')) return;
        if (field.closest('[data-design-search], [data-kit-off], [data-sign-field]')) return;
        field.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      });
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      cancelAnimationFrame(frame);
    };
  }, []);
}

// Keep the material tokens on the document so portalled tools and the drawer
// use the same values as the shell. No extra layout box around the application.
export function DesignSurfaceProvider({ children }: { children: ReactNode }) {
  useFieldTabVisibility();
  const solid = useSolidSurfaces();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--glass-frost', FROSTED.frost + 'px');
    root.style.setProperty('--glass-day', String(FROSTED.light.saturation));
    root.style.setProperty('--glass-night', String(FROSTED.dark.saturation));
  }, []);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-solid-surfaces', solid);
  }, [solid]);
  return <GlassSurfaceProvider surface="hybrid"><GlassPreference solid={solid}>{children}</GlassPreference></GlassSurfaceProvider>;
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
