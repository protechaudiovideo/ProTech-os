import * as React from 'react';

/**
 * Stacking for the kit's floating layers inside one module. The kit's dialogs and menus sit at z-50, above the
 * shell. A module with its own floating chrome above that (Time Clock's floating nav at z-[200], ProTrack's
 * bottom bar at z-[200]) wraps its screens in this provider so the kit's layers open above that chrome; the
 * portals keep the context. Values are whole Tailwind classes, written out where they are set so Tailwind
 * generates them. A `className` given at a call site still wins.
 */
export interface OverlayLayers {
  /** Dialog, alert dialog and sheet overlay (the dimmed backdrop). */
  overlay?: string;
  /** Dialog, alert dialog and sheet panel. */
  dialog?: string;
  /** Select, popover and dropdown menu lists. */
  menu?: string;
  /** Phones: keep dialogs centred in the visible part of the screen while the on-screen keyboard is open, and
   *  scroll the focused field into view (Time Clock's dialogs did this). */
  fitVisualViewport?: boolean;
}

const OverlayLayersContext = React.createContext<OverlayLayers>({});

export function OverlayLayersProvider({ layers, children }: { layers: OverlayLayers; children: React.ReactNode }) {
  return <OverlayLayersContext.Provider value={layers}>{children}</OverlayLayersContext.Provider>;
}

export function useOverlayLayers(): OverlayLayers {
  return React.useContext(OverlayLayersContext);
}
