'use client';

import * as React from 'react';
import { motionStyle } from '@/components/ds/motion';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '@/lib/utils';

const TooltipProvider = TooltipPrimitive.Provider;

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 4, style, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      style={{ ...motionStyle('menu'), ...style }}
      className={cn(
        // Design system: a small dark label (light in dark mode), 12px, like macOS help tags; never the brand blue.
        'z-50 overflow-hidden rounded-lg bg-foreground px-2.5 py-1 text-[12px] font-medium leading-4 text-background shadow-md pt-motion-pair pt-motion-menu [--pt-origin:var(--radix-tooltip-content-transform-origin)]',
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
