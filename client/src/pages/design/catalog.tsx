import { LayoutRow } from '@/components/ui/layout-stack';
import { BoardStageTabs } from '@/components/ds/board-stage-tabs';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUp, Check, ChevronDown, FileText, Filter, Receipt, RotateCcw } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { SectionPicker } from '@/components/ui/section-picker';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useToast } from '@/hooks/use-toast';

// One index provides the menu, stable link targets and display names. Sections
// stay mounted so jumping between them never loses a selection or typed value.
const sections = {
  styles: ['Foundations', 'Shared and local styles'],
  colour: ['Foundations', 'Color'],
  type: ['Foundations', 'Type'],
  writing: ['Foundations', 'Writing'],
  buttons: ['Controls', 'Buttons'],
  edit: ['Controls', 'Edit and rename'],
  kit: ['Controls', 'Menus, fields and dialogs'],
  segmented: ['Controls', 'Segmented control'],
  navigation: ['Navigation', 'App navigation'],
  'page-header': ['Navigation', 'Page header'],
  sheet: ['Navigation', 'Bottom sheet'],
  cards: ['Content', 'Cards and disclosures'],
  list: ['Content', 'List rows'],
  badges: ['Content', 'Status badges'],
  job: ['Content', 'Job header and section bands'],
  timeline: ['Content', 'Timeline'],
  empty: ['Content', 'Empty states'],
} as const;

type SectionId = keyof typeof sections;
const families = Array.from(new Set(Object.values(sections).map(([family]) => family)));

export function CatalogMenu() {
  const navigating = useRef(false);
  useEffect(() => {
    // Lazy loading can finish after the browser's initial fragment lookup.
    const hash = window.location.hash.slice(1);
    if (hash.startsWith('ds-')) document.getElementById(hash)?.scrollIntoView();
  }, []);
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) navigating.current = false; }}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" data-testid="design-catalog">Browse <ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Component families" className="w-[min(17rem,calc(100vw-2rem))]"
        onCloseAutoFocus={(event) => { if (navigating.current) event.preventDefault(); }}>
        {families.map((family, index) => (
          <div key={family}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{family}</DropdownMenuLabel>
            {Object.entries(sections).map(([key, [group, title]]) => group === family && (
              <DropdownMenuItem asChild key={key} onSelect={() => { navigating.current = true; }}>
                <a href={`#ds-${key}`}>{title}</a>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Section({ id, note, children }: { id: SectionId; note?: ReactNode; children: ReactNode }) {
  const title = sections[id][1];
  return (
    <section className="mt-8 first:mt-0" aria-labelledby={`ds-${id}`} data-testid={`design-section-${id}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={`ds-${id}`} tabIndex={-1} className="scroll-mt-4 text-title text-ink">{title}</h2>
        {id !== 'styles' && <Button asChild variant="ghost" size="sm" iconOnly="always">
          <a href="#ds-catalog" aria-label="Back to component catalog"><ArrowUp /></a>
        </Button>}
      </div>
      {note && <p className="mt-1 max-w-2xl text-small text-ink-muted">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

const actionStyles = {
  default: 'Primary',
  secondary: 'Tinted',
  outline: 'Neutral',
  ghost: 'Plain',
} satisfies Partial<Record<NonNullable<ButtonProps['variant']>, string>>;

export function StylePreview() {
  const { toast } = useToast();
  const [strong, setStrong] = useState(false);
  const [local, setLocal] = useState<keyof typeof actionStyles>('default');
  // Only the two specimens inherit this override. Clearing style restores the
  // real theme tokens, including the OS's increased-contrast preference.
  const sampleStyle = strong ? {
    '--action-blue': 'var(--action-contrast)',
    '--control-face': 'hsl(var(--foreground) / .16)',
  } as CSSProperties : undefined;

  return (
    <Section id="styles" note="Change the shared palette for both examples or swap just the proposal button. Changes stay in this preview.">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <LayoutRow wrap={false}>
          <Switch id="design-contrast" data-testid="design-contrast" checked={strong} onCheckedChange={setStrong} />
          <Label htmlFor="design-contrast">Stronger contrast</Label>
        </LayoutRow>
        <Button variant="ghost" size="sm" className="ml-auto" data-testid="design-sample-reset"
          disabled={!strong && local === 'default'} onClick={() => { setStrong(false); setLocal('default'); }}>
          <RotateCcw /> Reset
        </Button>
      </div>
      <div className="mt-2 grid min-w-0 gap-2 md:grid-cols-2" style={sampleStyle} data-testid="design-style-samples">
        {(['invoice', 'proposal'] as const).map((item) => {
          const invoice = item === 'invoice';
          const variant = invoice ? 'default' : local;
          const title = invoice ? 'Invoice' : 'Proposal';
          const Icon = invoice ? Receipt : FileText;
          return (
            <Card key={item} className="min-w-0">
              <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3">
                <LayoutRow wrap={false}>
                  <Icon className="size-5 text-brand-ink" aria-hidden />
                  <div>
                    <h3 className="text-sm font-semibold">{title}</h3>
                    <p className="text-label text-ink-muted">{actionStyles[variant]}</p>
                  </div>
                </LayoutRow>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="outline" aria-label={`Edit sample ${item}`}
                    onClick={() => toast({ title: `Edit ${item} · Neutral button` })}>Edit</Button>
                  <Button size="sm" variant={variant} aria-label={`Review sample ${item}`} data-testid={`design-sample-${item}`}
                    onClick={() => toast({ title: `Review ${item} · ${actionStyles[variant]} button` })}>Review</Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <FieldStack className="mt-3 max-w-xs max-md:me-16">
        <Label htmlFor="design-local-action">Proposal button</Label>
        <Select value={local} onValueChange={(variant) => setLocal(variant as keyof typeof actionStyles)}>
          <SelectTrigger id="design-local-action" data-testid="design-local-action"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(actionStyles).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </FieldStack>
      <p className="mt-3 max-w-2xl text-small text-ink-muted">Both cards use the same Button component. A published change to a shared style reaches every page that uses it. Picking a different style for one button leaves the others alone.</p>
    </Section>
  );
}

const cardOptions = [
  { value: 'standard', label: 'Standard', use: 'Group related details with a subtle edge.' },
  { value: 'compact', label: 'Compact', use: 'Keep client details together in dense records.' },
  { value: 'inset', label: 'Inset', use: 'Separate supporting information inside another surface.' },
  { value: 'quiet', label: 'Quiet', use: 'Remove the edge when the surrounding layout already groups the content.' },
] as const;

export function CardPreview() {
  const [variant, setVariant] = useState<typeof cardOptions[number]['value']>('standard');
  const active = cardOptions.find(option => option.value === variant)!;
  return (
    <Section id="cards" note="Compare the same details in four card styles. Open the activity row to check its spacing.">
      <div className="grid items-start gap-3 md:grid-cols-[1fr_2fr]">
        <div>
          <SectionPicker label="Card style" value={variant} options={cardOptions} onValueChange={setVariant} testId="design-section-picker" />
          <p className="mt-1.5 text-small text-ink-muted" aria-live="polite">{active.use}</p>
        </div>
        <Card variant={variant === 'compact' ? 'standard' : variant} density={variant === 'compact' ? 'compact' : 'standard'} data-testid="design-card-example">
          <CardContent className={variant === 'compact' ? 'pt-3' : 'p-3'}>
            <div className="flex flex-wrap items-center gap-2 md:justify-between">
              <h3 className="text-heading">Dining room audio</h3>
              <span className="text-sm font-semibold tabular-nums">$1,640.00</span>
            </div>
            <details className="mt-2 border-t border-line pt-1">
              <DisclosureSummary data-testid="design-disclosure">Recent activity</DisclosureSummary>
              <p className="text-small text-ink-muted">Ceiling speakers added to the quote.</p>
            </details>
          </CardContent>
        </Card>
      </div>
    </Section>
  );
}

const boardExamples = [
  { value: 'new', label: 'New', columnId: 'sample-new', records: ['Media room', 'Garden speakers'] },
  { value: 'discovery', label: 'Discovery', columnId: 'sample-discovery', records: ['Kitchen audio'] },
  { value: 'quoted', label: 'Quoting', columnId: 'sample-quoted', records: ['Living room audio'] },
  { value: 'sent', label: 'Sent', columnId: 'sample-sent', records: [] },
];

export function BoardPreview() {
  const [stage, setStage] = useState('new');
  return (
    <div className="mt-3 max-w-md">
      <h3 className="mb-1 text-sm font-semibold">Board stages</h3>
      <p className="mb-2 text-small text-ink-muted">Use the arrow keys to switch stages. Home and End jump to the first and last.</p>
      <BoardStageTabs
        layout="stacked"
        value={stage}
        onSelect={setStage}
        stages={boardExamples.map(item => ({ ...item, count: item.records.length }))}
      />
      {boardExamples.map(item => (
        <div key={item.value} id={item.columnId} role="tabpanel" aria-label={item.label}
          hidden={stage !== item.value} tabIndex={0} className="mt-2 text-sm text-ink">
          {item.records.join(' · ') || 'No opportunities'}
        </div>
      ))}
    </div>
  );
}

// A local selection demonstrates the same searchable picker used for project rooms.
export function RoomPickerPreview() {
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState('');
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" data-testid="design-room-filter"><Filter />{room || 'Filter'}</Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="w-56 max-w-[calc(100vw-24px)] p-1">
        <Command label="Room">
          <CommandInput placeholder="Find a room" />
          <CommandList>
            <CommandEmpty>No matching rooms.</CommandEmpty>
            {['', 'Kitchen', 'Media room', 'Office'].map(choice => (
              <CommandItem key={choice} onSelect={() => { setRoom(choice); setOpen(false); }}>
                {choice || 'All rooms'}
                {choice === room && <Check className="ml-auto" aria-hidden />}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
