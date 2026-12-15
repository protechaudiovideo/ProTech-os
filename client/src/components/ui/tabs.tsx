import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { useGlassHost } from '@/components/ui/glass';

// Liquid Glass (D-46): the tab strip is the kit's travelling lens on our Radix Tabs. The selected tab carries a flat
// highlight (`data-glass-highlight`); when the selection changes the lens leaves it, swells into clear glass that
// bends the tabs it passes, and settles on the new one. Radix keeps the behaviour (roles, arrow keys, focus,
// controlled and uncontrolled values). Without WebGL2 the flat marker travels; reduced motion updates it instantly.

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
  const { on, ref: setRef, node, covered } = useGlassHost<HTMLDivElement>(true, ref);
  const value = React.useContext(TabsValueContext);
  useSelectionTravel(on ? null : node, value);
  return (
    <TabsPrimitive.List
      ref={setRef}
      data-glass-host={on ? '' : undefined}
      className={cn(
        'relative isolate inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground',
        className,
      )}
      {...props}
    >
      {on && <GlassLens value={value ?? null} disabled={covered} />}
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, children, value, ...props }, ref) => {
  const selected = React.useContext(TabsValueContext) === value;
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      value={value}
      className={cn(
        'relative inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground [[data-glass-moving]_&]:transition-none',
        className,
      )}
      {...props}
    >
      {/* The flat highlight of the selected tab: the lens's colour and corners, hidden while the lens travels. */}
      <span
        aria-hidden
        data-glass-highlight={selected ? '' : undefined}
        className={cn('pointer-events-none absolute inset-0 rounded-[inherit] bg-background shadow [[data-glass-moving]_&]:opacity-0', !selected && 'invisible')}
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
