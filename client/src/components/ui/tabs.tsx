import { ChoiceItems } from '@/components/ui/choice-items';
import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { peerRow } from './peer-row';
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
  const triggers = React.Children.toArray(children);
  const allIndex = triggers.findIndex(child =>
    React.isValidElement<{ value: string }>(child) && child.type === TabsTrigger && child.props.value === 'all');
  return (
    <TabsPrimitive.List
      ref={setNode}
      data-slot="section-tabs"
      className={cn(
        peerRow('fit'), 'relative isolate inline-grid min-h-9 max-w-full overflow-x-auto no-scrollbar text-ink-muted', choiceTrack,
        className,
      )}
      {...props}
    >
      {triggers.length >= 4 && triggers.every((child): child is React.ReactElement => React.isValidElement(child) && child.type === TabsTrigger)
        ? <ChoiceItems allIndex={allIndex} value={value}>{triggers}</ChoiceItems>
        : children}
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
        'relative inline-flex min-w-0 items-center justify-center px-3 max-sm:px-1.5 py-1 ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-ink', choiceLabel, 'whitespace-normal text-center',
        density === 'compact' && 'min-h-control-compact gap-1.5 px-2.5 max-sm:px-0.5 focus-visible:ring-offset-0',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        data-glass-highlight={selected ? '' : undefined}
        className={cn('pointer-events-none absolute inset-0 rounded-[inherit] ', choiceMarker, !selected && 'invisible')}
      />
      <span className={cn('relative z-20 inline-flex max-w-full items-center justify-center gap-[inherit]',
        density === 'compact' && 'max-[360px]:text-label')}>{children}</span>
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
