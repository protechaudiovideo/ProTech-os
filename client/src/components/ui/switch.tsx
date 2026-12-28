import * as React from 'react';
import * as SwitchPrimitives from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';
import { useDialogTabIndex } from './button';
import { choiceClass } from './kit-styles';

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => {
  const tabIndex = useDialogTabIndex(props.asChild);
  return (
    <SwitchPrimitives.Root
      ref={ref}
      tabIndex={tabIndex}
      data-kit-choice=""
      className={cn(
        choiceClass,
        'peer inline-flex h-[22px] w-[40px] items-center rounded-full border-2 border-transparent bg-input data-[state=checked]:bg-primary', // design-exception: two 18px thumb widths plus both 2px borders at every text scale
        className,
      )}
      {...props}
    >
      <SwitchPrimitives.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-[18px] rounded-full bg-white transition-transform motion-reduce:transition-none data-[state=checked]:translate-x-[18px]"
      />
    </SwitchPrimitives.Root>
  );
});
Switch.displayName = SwitchPrimitives.Root.displayName;

export { Switch };
