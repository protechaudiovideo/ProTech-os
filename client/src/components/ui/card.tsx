import * as React from 'react';
import { cardSurfaces, type CardVariant } from './surfaces';
import { cn } from '@/lib/utils';

// Let the whole card choose its rhythm once. A nested card starts a fresh
// density, and a flush table can still opt out of padding with p-0.
type CardDensity = 'standard' | 'compact';
const Density = React.createContext<CardDensity>('standard');

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  density?: CardDensity;
}
const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, variant = 'standard', density = 'standard', ...props }, ref) => (
    <Density.Provider value={density}>
      <div ref={ref} data-slot="card" data-card-variant={variant} data-card-density={density}
        className={cn(cardSurfaces[variant], density === 'compact' && 'min-w-0', className)} {...props} />
    </Density.Provider>
  ),
);
Card.displayName = 'Card';

const CardHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn('flex flex-col space-y-1',
      React.useContext(Density) === 'compact' ? 'px-4 pb-2 pt-3' : 'p-5',
      '[[data-card-variant=inset]>&]:p-3', className)}
    {...props}
  />
));
CardHeader.displayName = 'CardHeader';

const CardTitle = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    data-slot="card-title"
    className={cn('font-semibold',
      React.useContext(Density) === 'compact' ? 'text-body-strong leading-5' : 'text-heading tracking-[-0.01em]',
      className)}
    {...props}
  />
));
CardTitle.displayName = 'CardTitle';

const CardDescription = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn('text-small text-muted-foreground', className)}
    {...props}
  />
));
CardDescription.displayName = 'CardDescription';

function useCardBodyPadding() {
  return cn(React.useContext(Density) === 'compact' ? 'px-4 pb-3.5 pt-0' : 'p-5 pt-0',
    '[[data-card-variant=inset]>&]:px-3 [[data-card-variant=inset]>&]:pb-3');
}

const CardContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn(useCardBodyPadding(), className)} {...props} />
));
CardContent.displayName = 'CardContent';

const CardFooter = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn('flex items-center', useCardBodyPadding(), className)}
    {...props}
  />
));
CardFooter.displayName = 'CardFooter';

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
};
