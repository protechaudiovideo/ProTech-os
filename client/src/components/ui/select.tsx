'use client';

import * as React from 'react';
import { motionStyle } from '@/components/ds/motion';
import * as SelectPrimitive from '@radix-ui/react-select';
import { cn } from '@/lib/utils';
import { useDialogTabIndex } from './button';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useOverlayLayers } from '@/components/ui/overlay-layers';
import { fieldClass, menuChoiceClass, menuItemClass, menuLabelClass, menuSeparatorClass, menuSurfaceClass } from '@/components/ui/kit-styles';
import { MenuSelectionMark } from './menu-selection-mark';
import './menu-surface.css';

const Select = SelectPrimitive.Root;

const SelectGroup = SelectPrimitive.Group;

const SelectValue = SelectPrimitive.Value;

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> & {
    density?: 'standard' | 'compact';
    inset?: 'compact' | 'responsive';
  }
>(({ className, children, density, inset, ...props }, ref) => {
  const tabIndex = useDialogTabIndex(props.asChild);
  return (
    <SelectPrimitive.Trigger
      ref={ref}
      tabIndex={tabIndex}
      data-kit-select=""
      data-select-inset={inset}
      data-clear-control="select"
      className={cn(
        // Design system: exactly the inputs' field (kit-styles fieldClass), with the chevron at the right.
        fieldClass,
        'flex h-control-standard min-w-0 w-full items-center justify-between gap-2 whitespace-nowrap pl-3 pr-2.5 py-1 text-left data-[placeholder]:text-muted-foreground data-[state=open]:border-foreground/60 [&>span]:min-w-0 [&>span]:truncate [&>svg]:size-icon',
        density === 'compact' && 'h-control-compact',
        inset === 'compact' && 'gap-1 px-2',
        inset === 'responsive' && '@max-[22rem]:px-2', // design-exception: Two icon pickers share the existing narrow form container.
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
});
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

const SelectScrollUpButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      'flex cursor-default items-center justify-center py-1',
      className,
    )}
    {...props}
  >
    <ChevronUp className="h-4 w-4" />
  </SelectPrimitive.ScrollUpButton>
));
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName;

const SelectScrollDownButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      'flex cursor-default items-center justify-center py-1',
      className,
    )}
    {...props}
  >
    <ChevronDown className="h-4 w-4" />
  </SelectPrimitive.ScrollDownButton>
));
SelectScrollDownButton.displayName =
  SelectPrimitive.ScrollDownButton.displayName;

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = 'popper', collisionPadding = 8, sideOffset = 4, style, ...props }, ref) => {
  const layers = useOverlayLayers();
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={ref}
        data-clear-menu=""
        className={cn(
          // Tailwind 4 reads a CSS variable in parentheses (`max-h-[--x]` is no rule at all): the list never grows
          // past the room Radix measured, so a long list scrolls inside its viewport instead of running off a phone.
          'relative z-50 max-h-(--radix-select-content-available-height) min-w-[8rem] overflow-clip pt-motion-pair pt-motion-menu [--pt-origin:var(--radix-select-content-transform-origin)]',
          menuSurfaceClass,
          layers.menu,
          className,
        )}
        position={position}
        collisionPadding={collisionPadding}
        sideOffset={sideOffset}
        style={{ ...motionStyle('menu'), ...style }}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          className={cn(
            'overscroll-contain p-1',
            position === 'popper' &&
              'h-[var(--radix-select-trigger-height)] w-full min-w-[min(calc(var(--radix-select-trigger-width)-2px),calc(100vw-18px))]',
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
});
SelectContent.displayName = SelectPrimitive.Content.displayName;

const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn(menuLabelClass, className)}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(
      menuItemClass,
      menuChoiceClass,
      'w-full',
      className,
    )}
    {...props}
  >
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <SelectPrimitive.ItemIndicator asChild>
      <MenuSelectionMark />
    </SelectPrimitive.ItemIndicator>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn(menuSeparatorClass, className)}
    {...props}
  />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
};
