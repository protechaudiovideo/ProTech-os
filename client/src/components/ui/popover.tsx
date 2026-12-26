import * as React from 'react';
import { motionStyle } from '@/components/ds/motion';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '@/lib/utils';
import { useOverlayLayers } from '@/components/ui/overlay-layers';
import { menuSurfaceClass } from '@/components/ui/kit-styles';

const Popover = PopoverPrimitive.Root;

const PopoverTrigger = PopoverPrimitive.Trigger;

const PopoverAnchor = PopoverPrimitive.Anchor;

// Self-padded content (e.g. a calendar), compact action lists and forms.
const popoverInset = { none: 'p-0', compact: 'p-2', form: 'p-3' } as const;

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    /** Keep the popup in its own editing group when that group manages focus. */
    portalled?: boolean;
    inset?: keyof typeof popoverInset;
  }
>(({ portalled = true, inset, className, align = 'center', sideOffset = 4, children, style, ...props }, ref) => {
  const layers = useOverlayLayers();
  const Wrapper = portalled ? PopoverPrimitive.Portal : React.Fragment;
  return (
    <Wrapper>
      <PopoverPrimitive.Content
        ref={ref}
        data-clear-menu=""
        align={align}
        sideOffset={sideOffset}
        className={cn(
          // Design system: the same floating surface as menus and select lists (kit-styles menuSurfaceClass).
          'z-50 w-72 p-4 text-[14px] pt-motion-pair pt-motion-menu [--pt-origin:var(--radix-popover-content-transform-origin)]',
          menuSurfaceClass,
          layers.menu,
          inset && popoverInset[inset],
          className,
        )}
        style={{ ...motionStyle('menu'), ...style }}
        {...props}
      >
        {children}
      </PopoverPrimitive.Content>
    </Wrapper>
  );
});
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
