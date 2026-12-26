import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { choiceLabel, choiceMarker, choiceTrack } from './collection-styles';

/** The selected value, for the triggers to draw the highlight in the selected one. */
const TabsValueContext = React.createContext<string | undefined>(undefined);

const Tabs = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root>
>(({ value, defaultValue, onValueChange, ...props }, ref) => {
  const [inner, setInner] = React.useState(defaultValue);
  const current = value ?? inner;
  return (
    <TabsValueContext.Provider value={current}>
      <TabsPrimitive.Root
        ref={ref}
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next) => {
          if (value === undefined) setInner(next);
          onValueChange?.(next);
        }}
        {...props}
      />
    </TabsValueContext.Provider>
  );
});
Tabs.displayName = TabsPrimitive.Root.displayName;

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, ref) => {
  const [node, setNode] = React.useState<HTMLDivElement | null>(null);
  React.useImperativeHandle(ref, () => node!, [node]);
  const value = React.useContext(TabsValueContext);
  useSelectionTravel(node, value);
  return (
    <TabsPrimitive.List
      ref={setNode}
      data-slot="section-tabs"
      className={cn(
        'relative isolate inline-flex h-9 items-center justify-center text-ink-muted', choiceTrack,
        className,
      )}
      {...props}
    >
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger> & { density?: 'standard' | 'compact' }
>(({ className, children, value, density = 'standard', ...props }, ref) => {
  const selected = React.useContext(TabsValueContext) === value;
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      value={value}
      className={cn(
        'relative inline-flex items-center justify-center px-3 py-1 ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-ink', choiceLabel,
        density === 'compact' && 'min-h-control-compact gap-1.5 px-2.5 max-sm:px-1.5 focus-visible:ring-offset-0',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        data-glass-highlight={selected ? '' : undefined}
        className={cn('pointer-events-none absolute inset-0 rounded-[inherit] ', choiceMarker, !selected && 'invisible')}
      />
      <span className="relative z-20 inline-flex items-center justify-center gap-[inherit]">{children}</span>
    </TabsPrimitive.Trigger>
  );
});
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => {
  const selected = React.useContext(TabsValueContext) === props.value;
  return (
    <TabsPrimitive.Content
      ref={ref}
      className={cn(
        'mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        selected && 'pt-results-enter',
        className,
      )}
      {...props}
    />
  );
});
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
