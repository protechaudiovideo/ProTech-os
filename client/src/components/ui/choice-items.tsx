import type { ReactElement, ReactNode } from 'react';
import { useIsPhone } from '@/components/ds/use-phone';
import { useTabStrip } from './use-tab-strip';

export const MAX_VISIBLE_CHOICES = 4;

/** Keep the reset and any tools outside the scrolling, masked region. */
function ScrollingChoices({ children, value }: { children: ReactElement[]; value?: string }) {
  const strip = useTabStrip(value);
  return (
    <div ref={strip.ref} {...strip.attrs} data-choice-scroll="" data-no-edge-swipe=""
      className="tab-strip no-scrollbar overflow-x-auto">
      <div className="pt-choices grid grid-flow-col">{children}</div>
    </div>
  );
}

/**
 * A reset is a different action from picking a stage. Count the full group
 * before lifting the reset. Move the actual control so links, tab semantics,
 * focus stops and callbacks remain owned by the original component.
 */
export function ChoiceItems({ children, allIndex, detail, value }: {
  children: ReactElement[];
  allIndex: number;
  detail?: ReactNode;
  value?: string;
}) {
  const phone = useIsPhone();
  if (!phone || children.length < 4) return <>{children}</>;
  const reset = children[allIndex];
  const peers = reset ? children.filter((_, i) => i !== allIndex) : children;
  return (
    <>
      {reset && (
        <div data-choice-summary="">
          {reset}
          {detail}
        </div>
      )}
      {peers.length > MAX_VISIBLE_CHOICES ? <ScrollingChoices value={value}>{peers}</ScrollingChoices> : peers}
    </>
  );
}
