import type { ReactNode } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from './dropdown-menu';
import { TabsList, TabsTrigger } from './tabs';

export interface SectionOption<T extends string = string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  suffix?: ReactNode;
  testId?: string;
}

interface SectionPickerProps<T extends string> {
  label: string;
  value: T;
  options: readonly SectionOption<T>[];
  onValueChange: (value: T) => void;
  className?: string;
  testId?: string;
}

/** A compact local section switcher. The page controls the current section,
 * permitted options and draft state. Navigation never submits the form. */
export function SectionPicker<T extends string>({
  label, value, options, onValueChange, className, testId,
}: SectionPickerProps<T>) {
  const current = options.find(option => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid={testId}
          className={cn('group min-w-0 max-w-full', className)}
        >
          <span className="sr-only">{label}, </span>
          <span className="truncate">{current?.label ?? label}</span>
          <ChevronDown aria-hidden className="motion-safe:transition-transform group-data-[state=open]:rotate-180" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-section-menu="" align="start" aria-label={label} className="w-52">
        <DropdownMenuRadioGroup value={value}>
          {options.map(({ value: id, label: name, icon: Icon, suffix }) => (
            <DropdownMenuRadioItem
              key={id}
              value={id}
              textValue={name}
              data-testid={testId ? `section-option-${id}` : undefined}
              onSelect={() => onValueChange(id)}
            >
              {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
              {name}
              {suffix}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Inside controlled Tabs, render a single row of short tab names when there
 * is room. A narrow container (including split view) gets one menu instead.
 * The panel and its owner stay mounted when the container changes size. */
export function SectionTabs<T extends string>(props: SectionPickerProps<T>) {
  return (
    <div className="@container/sections min-w-0">
      <div className="@lg/sections:hidden">
        <SectionPicker {...props} />
      </div>
      <TabsList aria-label={props.label} className="hidden w-full @lg/sections:flex">
        {props.options.map(option => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            data-testid={option.testId}
            className="min-w-0 flex-1 px-1"
          >
            {option.label}
            {option.suffix}
          </TabsTrigger>
        ))}
      </TabsList>
    </div>
  );
}
