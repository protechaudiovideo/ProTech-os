import { SearchAddButton } from '@/components/ds/search-dock';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { ReplyField } from '@/components/ui/reply-field';
import { SearchField } from '@/components/ui/search-field';
import { FieldStack } from '@/components/ui/field-stack';
import { BoardPreview, CardPreview, CatalogMenu, RoomPickerPreview, Section, StylePreview } from './design/catalog';
import { useState, type ReactNode } from 'react';
import {
  Camera, CheckCircle2, ChevronDown, ClipboardList, Copy, FileText, Filter, MapPin, MoreHorizontal, Package, PhoneCall, Plus, Receipt, Share, Trash2, Truck, TriangleAlert,
} from 'lucide-react';
import { EditIcon } from '@/components/ds/edit-icon';
import {
  BandStack, BottomSheet, EmptyState, Figure, IconButton, JobHeader, ListGroup, ListRow, PageHeader, Segmented, SectionBand, StageStrip,
  STATUS_TONE_MEANING, StatusBadge, Timeline, useFab, type StatusTone, type TimelineStep,
} from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import { PROJECT_STAGES } from '@shared/project-stages';
import { cn } from '@/lib/utils';

const COLOURS: Array<{ name: string; v: string; note: string; direct?: boolean }> = [
  { name: 'action-blue', v: '--action-blue', note: 'Primary buttons', direct: true },
  { name: 'control-face', v: '--control-face', note: 'Neutral controls', direct: true },
  { name: 'canvas', v: '--canvas', note: 'Page' },
  { name: 'surface', v: '--surface', note: 'Cards, lists, bars' },
  { name: 'surface-sunk', v: '--surface-sunk', note: 'Bands, pressed rows' },
  { name: 'line', v: '--line', note: 'Hairlines' },
  { name: 'control-border', v: '--control-border', note: 'Input edges' },
  { name: 'ink', v: '--ink', note: 'Text' },
  { name: 'ink-muted', v: '--ink-muted', note: 'Meta lines' },
  { name: 'brand', v: '--brand', note: 'Icons and links' },
  { name: 'brand-soft', v: '--brand-soft', note: 'Selection, secondary' },
  { name: 'brand-ink', v: '--brand-ink', note: 'Text on brand-soft' },
  { name: 'brand-sky', v: '--brand-sky', note: 'Logo, primary fill, charts' },
  { name: 'brand-indigo', v: '--brand-indigo', note: 'Logo, second series' },
  { name: 'ok', v: '--ok', note: 'Done' },
  { name: 'ok-soft', v: '--ok-soft', note: 'Done badge' },
  { name: 'warn', v: '--warn', note: 'Waiting' },
  { name: 'warn-soft', v: '--warn-soft', note: 'Waiting badge' },
  { name: 'danger', v: '--danger', note: 'Problem' },
  { name: 'danger-soft', v: '--danger-soft', note: 'Problem badge' },
];

const TYPE: Array<{ cls: string; name: string; sample: string; use: string }> = [
  { cls: 'text-display', name: 'display 28/34', sample: 'Today', use: 'The page title, once per screen' },
  { cls: 'text-title', name: 'title 20/26', sample: 'Equipment', use: 'Section and sheet titles' },
  { cls: 'text-heading', name: 'heading 16/22', sample: 'Araknis AN-220 switch', use: 'Card titles' },
  { cls: 'text-body', name: 'body 15/22', sample: 'Delivered to the shop at 2:14 PM.', use: 'Running text' },
  { cls: 'text-body-strong', name: 'body-strong 15/22', sample: 'Deposit received', use: 'Emphasis' },
  { cls: 'text-control font-medium', name: 'control 14/20', sample: 'Review proposal', use: 'Buttons, selectors and search' },
  { cls: 'text-row', name: 'row 14/18', sample: 'Sonos Amp', use: 'List titles' },
  { cls: 'text-small text-ink-muted', name: 'small 13/18', sample: 'FedEx · 5507 5123 4567', use: 'Help text, compact actions' },
  { cls: 'text-label', name: 'label 12/16', sample: 'Delivered', use: 'Secondary details and badges' },
];

const TRACKING: TimelineStep[] = [
  { id: 'ordered', label: 'Ordered from Snap One', detail: 'PO-3101 · Ben', when: 'Dec 8', state: 'done' },
  { id: 'approved', label: 'Order approved', detail: 'GrokBot placed it', when: 'Dec 8', state: 'done' },
  { id: 'shipped', label: 'Shipped', detail: 'FedEx · 5507 5123 4567', when: 'Dec 9', state: 'done' },
  { id: 'hub', label: 'At the FedEx hub', detail: 'King of Prussia, PA', when: 'Dec 10', state: 'done' },
  { id: 'out', label: 'Out for delivery', when: 'Today 8:12', state: 'now' },
  { id: 'delivered', label: 'Delivered to the shop', state: 'todo' },
  { id: 'checked', label: 'Checked in to stock', state: 'todo' },
];

/** A labelled specimen (a state of a component). */
function Specimen({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <p className="mb-2 text-label text-ink-muted">{label}</p>
      {children}
    </div>
  );
}

export function DesignPage() {
  const { toast } = useToast();
  const [exampleQuery, setExampleQuery] = useState('');
  const [reply, setReply] = useState('');
  const [exampleAnswer, setExampleAnswer] = useState('');
  const [preview, setPreview] = useState<'light' | 'dark'>(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  const [projectStatus, setProjectStatus] = useState('all');
  const [status, setStatus] = useState<'active' | 'delivered' | 'returns'>('active');
  const [filter, setFilter] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | 'deliver' | 'delete'>(null);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState('amp');

  const [section, setSection] = useState("Packages");
  // This page's own + button (phones): what a list page does with useFab.
  useFab({ label: 'Add sample package', icon: Plus, onClick: () => toast({ title: 'The + button does the page’s main “new” action.' }), testId: 'button-fab-design' });

  const say = (what: string) => () => toast({ title: what });

  return (
    <div id="ds-catalog" tabIndex={-1} className="mx-auto max-w-5xl scroll-mt-4" data-testid="page-design">
      <PageHeader
        title="Design System"
        description="Explore the shared components used across ProTech OS."
        actions={<><CatalogMenu /><Segmented aria-label="Preview theme" fill={false} value={preview} onChange={setPreview} options={[{ value: 'light', label: 'Light', testId: 'design-preview-light' }, { value: 'dark', label: 'Dark', testId: 'design-preview-dark' }]} testId="design-preview" /></>}
      />

      <div className={cn(preview, 'max-md:-mx-4 bg-background px-4 text-foreground md:rounded-2xl md:border md:border-line md:p-5')} data-testid="design-preview-pane" data-theme={preview}>
        <StylePreview />
        <CardPreview />

        <Section id="colour" note="Blue marks actions. Green means complete, amber means waiting and red signals a problem.">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {COLOURS.map((c) => (
              <div key={c.name} className="min-w-0">
                <div className="h-12 rounded-xl border border-line" style={{ background: c.direct ? `var(${c.v})` : `hsl(var(${c.v}))` }} />
                <p className="mt-1 truncate text-label text-ink">{c.name}</p>
                <p className="truncate text-small text-ink-muted">{c.note}</p>
              </div>
            ))}
          </div>
        </Section>

        <Section id="type" note="Use the device’s system font. Control labels and search placeholders use 14px. Headings and helper text have their own sizes.">
          <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {TYPE.map((t) => (
              <div key={t.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
                <span className={cn(t.cls, 'min-w-0')}>{t.sample}</span>
                <span className="text-small text-ink-muted">{t.name} · {t.use}</span>
              </div>
            ))}
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
              <Figure>$12,480.00</Figure>
              <span className="text-small text-ink-muted">figure 15/22 mono · money, quantities, tracking numbers</span>
            </div>
          </div>
        </Section>

        <Section id="buttons" note="Use flat white labels and icons on ProTech sky blue. Keep destructive labels red. Use compact buttons in rows.">
          <LayoutRow>
            <Button data-testid="design-button-primary" onClick={say('Sample marked delivered')}>Mark delivered</Button>
            <Button data-testid="design-button-row" size="row" variant="secondary" onClick={say('Add a note to the sample')}>Add note</Button>
            <Button variant="outline" onClick={say('Canceled')}>Cancel</Button>
            <Button variant="link" size="inline" data-testid="design-inline-link" asChild><a href="#ds-list">View all</a></Button>
            <Button variant="destructive" onClick={() => setSheet('delete')}>Delete sample</Button>
            <Button disabled={saving} onClick={() => { setSaving(true); setTimeout(() => setSaving(false), 1500); }}>{saving ? 'Saving…' : 'Save'}</Button>
            <Button disabled>Disabled</Button>
            <Button variant="secondary" size="icon" aria-label="More actions" asChild><a href="#ds-kit"><MoreHorizontal /></a></Button>
          </LayoutRow>
          <FieldStack className="mt-4 max-w-sm">
            <Label htmlFor="design-po">P.O. number</Label>
            <Input id="design-po" placeholder="PO-3101" />
            <p className="text-small text-ink-muted">P.O. numbers are PO- and four digits.</p>
          </FieldStack>
        </Section>

        <Section id="edit" note="Use the same 12px edit icon in buttons, menus and rows. Keep the full button tappable and give icon-only buttons a descriptive label.">
          <LayoutRow space="section">
            <Button variant="outline" size="sm" onClick={say('Edit package')}><EditIcon /> Edit package</Button>
            <div className="inline-flex items-center gap-1 text-body-strong">
              Sonos Amp
              <IconButton icon={EditIcon} aria-label="Rename Sonos Amp" onClick={say('Rename Sonos Amp')} />
            </div>
          </LayoutRow>
        </Section>

        <Section id="badges" note="Use a short status with a consistent meaning. Keep custom labels neutral.">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(Object.keys(STATUS_TONE_MEANING) as StatusTone[]).map((tone) => (
              <div key={tone} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
                <StatusBadge tone={tone} testId={`design-badge-${tone}`}>{{ ok: 'Delivered', warn: 'Waiting on vendor', danger: 'Overdue', info: 'In transit', neutral: 'Draft' }[tone]}</StatusBadge>
                <span className="min-w-0 text-small text-ink-muted">{STATUS_TONE_MEANING[tone]}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section id="kit" note="Menus offer actions. Selectors set a value. Use a popover for a small group of controls or a dialog for a decision.">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <Specimen label="Menu, select list and popover">
              <LayoutRow>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" data-testid="design-kit-menu"><MoreHorizontal /> Actions</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-56">
                    <DropdownMenuLabel>Sonos Amp (2)</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={say('Edit')}><EditIcon /> Edit<DropdownMenuShortcut>⌘E</DropdownMenuShortcut></DropdownMenuItem>
                    <DropdownMenuItem onSelect={say('Duplicate')}><Copy /> Duplicate</DropdownMenuItem>
                    <DropdownMenuItem onSelect={say('Share')}><Share /> Share tracking link</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem tone="destructive" onSelect={say('Delete')}><Trash2 /> Delete package</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Select defaultValue="fedex">
                  <SelectTrigger className="w-40" aria-label="Carrier" data-testid="design-kit-select"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="fedex">FedEx</SelectItem>
                    <SelectItem value="ups">UPS</SelectItem>
                    <SelectItem value="usps">USPS</SelectItem>
                    <SelectItem value="amazon">Amazon</SelectItem>
                  </SelectContent>
                </Select>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="icon" aria-label="Filter" data-testid="design-kit-popover"><Filter /></Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64">
                    <p className="text-[14px] font-semibold">Filter packages</p>
                    <p className="mt-1 text-small text-ink-muted">A popover holds a few controls about the thing it opened from.</p>
                    <div className="mt-3 flex items-center gap-2"><Checkbox id="design-kit-pop-late" defaultChecked /><Label htmlFor="design-kit-pop-late">Only late ones</Label></div>
                  </PopoverContent>
                </Popover>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="Copy tracking number"><Copy /></Button>
                  </TooltipTrigger>
                  <TooltipContent>Copy tracking number</TooltipContent>
                </Tooltip>
              </LayoutRow>
            </Specimen>
            <Specimen label="Dialog and confirm">
              <LayoutRow>
                <TextActionDialog
                  title="Add a note" label="Note" description="This is a preview. Nothing is sent or saved."
                  minLength={1} submitLabel="Add note" onConfirm={say('Sample note added')}
                >
                  <Button variant="secondary" data-testid="design-kit-dialog">Open a dialog</Button>
                </TextActionDialog>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" data-testid="design-kit-alert">Delete…</Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this package?</AlertDialogTitle>
                      <AlertDialogDescription>Its photos are deleted too. This can’t be undone.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep it</AlertDialogCancel>
                      <AlertDialogAction className="bg-destructive text-destructive-foreground">Delete package</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </LayoutRow>
            </Specimen>
            <Specimen label="Text, choices, notes and replies">
              <div className="grid max-w-sm gap-2">
                <Input placeholder="Package name" aria-label="Package name" />
                <Select defaultValue="shop">
                  <SelectTrigger aria-label="Where"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="shop">Shop, shelf B</SelectItem>
                    <SelectItem value="truck">Truck 2</SelectItem>
                  </SelectContent>
                </Select>
                <ChoiceField aria-label="Leave type" defaultValue="pto">
                  <option value="pto">PTO</option>
                  <option value="sick">Sick</option>
                </ChoiceField>
                <Textarea placeholder="Notes" aria-label="Notes" />
                <ReplyField
                  value={reply} onChange={setReply}
                  label="Your answer" sendLabel="Preview answer"
                  onSend={answer => { setExampleAnswer(answer); setReply(''); }}
                  inputTestId="design-reply"
                />
                <p role="status" className="text-small text-ink-muted [overflow-wrap:anywhere]">
                  {exampleAnswer ? <>Preview · {exampleAnswer}</> : 'Try a reply here. Nothing is sent.'}
                </p>
              </div>
            </Specimen>
            <Specimen label="Choices: checkbox, switch, radio">
              <div className="grid gap-3">
                <LayoutRow wrap={false}><Checkbox id="design-kit-check" defaultChecked /><Label htmlFor="design-kit-check">Text the customer when it ships</Label></LayoutRow>
                <LayoutRow wrap={false}><Switch id="design-kit-switch" defaultChecked /><Label htmlFor="design-kit-switch">Show delivered packages</Label></LayoutRow>
                <label className="grid max-w-sm gap-1">
                  <span className="text-small text-ink-muted">Embedded notes</span>
                  <Textarea variant="embedded" rows={1} placeholder="Add a detail" className="field-sizing-content" />
                </label>
                <RadioGroup defaultValue="shop" className="flex gap-4">
                  <LayoutRow wrap={false}><RadioGroupItem value="shop" id="design-kit-r1" /><Label htmlFor="design-kit-r1">Shop</Label></LayoutRow>
                  <LayoutRow wrap={false}><RadioGroupItem value="site" id="design-kit-r2" /><Label htmlFor="design-kit-r2">Job site</Label></LayoutRow>
                </RadioGroup>
              </div>
            </Specimen>
            <Specimen label="Kit badges (Badge): default, secondary, destructive, outline">
              <LayoutRow data-testid="design-kit-badges">
                <Badge>3 new</Badge>
                <Badge variant="secondary">Draft</Badge>
                <Badge variant="destructive">Overdue</Badge>
                <Badge variant="outline">Sonos</Badge>
              </LayoutRow>
            </Specimen>
            <Specimen label="Small buttons and icon buttons (toolbars, rows)">
              <LayoutRow>
                <Button size="sm"><Plus /> Add</Button>
                <RoomPickerPreview />
                <Button size="sm" variant="ghost"><Camera /> Photo</Button>
                <Button size="icon" variant="ghost" aria-label="Edit"><EditIcon /></Button>
                <Button size="icon" variant="ghost" aria-label="Delete"><Trash2 /></Button>
              </LayoutRow>
            </Specimen>
            <Specimen label="Search and results">
              <LayoutStack space="related" data-testid="design-search-stack">
                <SearchField label="Search example items" value={exampleQuery}
                  onChange={event => setExampleQuery(event.target.value)} />
                {'ceiling speaker'.includes(exampleQuery.trim().toLowerCase()) ? (
                  <LayoutRow className="justify-between">
                    <span className="text-row">Ceiling speaker</span>
                    <Badge variant="secondary">In stock</Badge>
                  </LayoutRow>
                ) : <EmptyState density="compact" title="No matching items" onClearFilter={() => setExampleQuery('')} />}
              </LayoutStack>
            </Specimen>
          </div>
        </Section>

        <Section id="page-header" note="One display title, a context line, up to three headline numbers that filter the list, and the primary action (a button on desktop, the + button on phones).">
          <div className="rounded-xl border border-line bg-canvas p-4">
            <PageHeader
              title="Packages"
              testId="design-page-header-title"
              description="From vendor and carrier emails · updated 2 min ago"
              primaryAction={{ label: 'Add package', icon: Plus, onClick: say('Add package') }}
              stats={[
                { value: 4, label: 'Today', onClick: () => setFilter((f) => (f === 'today' ? null : 'today')), active: filter === 'today', testId: 'design-stat-today' },
                { value: 12, label: 'In transit', onClick: () => setFilter((f) => (f === 'transit' ? null : 'transit')), active: filter === 'transit', testId: 'design-stat-transit' },
                { value: 2, label: 'Exceptions', tone: 'danger', onClick: () => setFilter((f) => (f === 'exceptions' ? null : 'exceptions')), active: filter === 'exceptions', testId: 'design-stat-exceptions' },
              ]}
              className="mb-0"
            />
          </div>
        </Section>

        <Section id="segmented" note="On phones, join up to three choices. Show four separate buttons at a time. Swipe for more.">
          <Segmented size="counted" aria-label="Package status" value={status} onChange={setStatus} testId="design-segmented" options={[
            { value: 'active', label: 'Active', count: 16, testId: 'design-seg-active' },
            { value: 'delivered', label: 'Delivered', count: 41, testId: 'design-seg-delivered' },
            { value: 'returns', label: 'Returns', count: 2, testId: 'design-seg-returns' },
          ]} />
          <BoardPreview />
          <div className="mt-3 max-w-md">
            <h3 className="mb-1 text-sm font-semibold">Filters with All</h3>
            <p className="mb-2 text-small text-ink-muted">For four or more choices on phones, put All above the stages. Tap it to show every project.</p>
            <Segmented size="counted" aria-label="Project status" value={projectStatus} onChange={setProjectStatus} testId="design-project-filters" options={[
              { value: 'all', label: 'All', count: 24 },
              { value: 'planning', label: 'Planning', count: 4 },
              { value: 'active', label: 'In progress', count: 13 },
              { value: 'complete', label: 'Complete', count: 7 },
            ]} />
          </div>
        </Section>

        <Section id="list" note="Group related records with thin dividers. Use a 14px semibold name, a 12px secondary line and one trailing status or amount.">
          <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
            <div>
              <ListGroup title="Arriving today" testId="design-list">
                <ListRow icon={Truck} tone="info" title="Sonos Amp (2)" meta={<>FedEx · <span className="font-mono">5507 5123 4567</span></>} end={<StatusBadge tone="info">Out for delivery</StatusBadge>} onClick={() => setSelected('amp')} selected={selected === 'amp'} testId="design-row-amp" />
                <ListRow icon={Package} tone="warn" title="Araknis AN-220-SW-F-24-POE switch for the Hadley-Whitmore rack" meta="UPS · 1Z999AA10123456784 · PO-3101" end={<StatusBadge tone="warn">Delayed</StatusBadge>} onClick={() => setSelected('switch')} selected={selected === 'switch'} />
                <ListRow icon={TriangleAlert} tone="danger" title="Origin D69 in-ceiling speakers (8)" meta="FedEx · address problem" end={<StatusBadge tone="danger">Exception</StatusBadge>} onClick={() => setSelected('speakers')} selected={selected === 'speakers'} />
              </ListGroup>
              <ListGroup title="Delivered">
                <ListRow icon={CheckCircle2} tone="ok" title="Control4 CORE 5 controller" meta="Shop · Dec 10" end={<StatusBadge tone="ok">Delivered</StatusBadge>} href="/design" />
                <ListRow icon={Package} title="Wall plates and keystones" meta="Not trackable · no link" end={<StatusBadge>Pending</StatusBadge>} />
                <ListRow icon={Package} title="Returned Episode amp" meta="Disabled row" disabled onClick={say('never')} />
              </ListGroup>
            </div>
            <div>
              <ListGroup title="Invoices" action={<Button variant="ghost" size="sm" tone="brand">View all</Button>}>
                <ListRow icon={Receipt} tone="ok" title="Smith residence · deposit" meta="INV-1042 · Paid Dec 9" end={<Figure>$14,550.00</Figure>} onClick={say('Open invoice')} />
                <ListRow icon={Receipt} tone="warn" title="Garcia theater · progress" meta="INV-1043 · Due Friday" end={<Figure>$8,200.00</Figure>} onClick={say('Open invoice')} />
                <ListRow icon={Receipt} tone="danger" title="Lopez kitchen audio" meta="INV-1039 · 12 days late" end={<Figure>$2,480.00</Figure>} onClick={say('Open invoice')} />
              </ListGroup>
              <ListGroup title="Row actions (IconButton)">
                <ListRow
                  icon={FileText}
                  title="5507 5123 4567"
                  meta="Each icon button has a label and a 32px tap target"
                  chevron={false}
                  end={(
                    <span className="flex items-center">
                      <IconButton icon={Copy} aria-label="Copy tracking number" onClick={say('Copied')} testId="design-iconbutton-copy" />
                      <IconButton icon={EditIcon} aria-label="Rename" onClick={say('Rename')} />
                      <IconButton icon={Trash2} tone="danger" aria-label="Delete package" onClick={() => setSheet('delete')} />
                    </span>
                  )}
                />
              </ListGroup>
            </div>
          </div>
        </Section>

        <Section id="job" note="The top of a job on a phone (Jobber's pattern): stage and number, name, customer and total, address with Directions, one primary action with a square “…”, then the seven-stage strip. Bands below hold one topic each; on desktop they become cards in two columns.">
          <div className="mx-auto max-w-md overflow-hidden rounded-2xl border border-line bg-surface-sunk md:mx-0 md:max-w-none md:border-0 md:bg-transparent">
            <JobHeader
              className="max-md:mx-0"
              stage="Prewire"
              jobNumber="J-2418"
              title="Smith residence theater"
              customer="Jordan Smith"
              total="$48,500.00"
              address="1450 Old Gulph Road, Villanova, PA 19085"
              primaryAction={{ label: 'Clock in', onClick: say('Clocked in at the Smith residence') }}
              menu={[
                { label: 'Take photo', icon: Camera, onSelect: say('Take photo') },
                { label: 'Call Jordan', icon: PhoneCall, onSelect: say('Call') },
                { label: 'Daily report', icon: ClipboardList, onSelect: say('Daily report') },
                { label: 'Mark delivered', icon: CheckCircle2, onSelect: () => setSheet('deliver') },
              ]}
            />
            <BandStack bleed={false} className="mt-2 md:mt-4">
              <SectionBand title="Instructions" action={<Button variant="ghost" size="sm" tone="brand">Edit</Button>}>
                <p className="text-body text-ink">Gate code 4417. Park on the left of the drive; the client works from home, so knock before using the saw.</p>
              </SectionBand>
              <SectionBand title="Equipment" status="12 of 14 on site" testId="design-band-equipment">
                <ul className="divide-y divide-line">
                  <li className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 truncate text-body">Sony VPL-XW5000ES projector</span><StatusBadge tone="ok">On site</StatusBadge></li>
                  <li className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 truncate text-body">Origin D69 in-ceiling speakers (8)</span><StatusBadge tone="warn">Arriving Fri</StatusBadge></li>
                </ul>
              </SectionBand>
              <SectionBand title="Schedule" status="3 visits">
                <Timeline steps={[
                  { id: 'a', label: 'Prewire day 1', detail: 'Terry, Sam', when: 'Dec 10', state: 'done' },
                  { id: 'b', label: 'Prewire day 2', detail: 'Terry', when: 'Today', state: 'now' },
                  { id: 'c', label: 'Trim out', when: 'Jan 6', state: 'todo' },
                ]} />
              </SectionBand>
              <SectionBand title="Money" action={<Button variant="ghost" size="sm" tone="brand">Invoices</Button>}>
                <dl className="grid grid-cols-2 gap-y-1 text-body">
                  <dt className="text-ink-muted">Contract</dt><dd className="text-right"><Figure>$48,500.00</Figure></dd>
                  <dt className="text-ink-muted">Paid</dt><dd className="text-right"><Figure>$14,550.00</Figure></dd>
                  <dt className="text-ink-muted">Due</dt><dd className="text-right"><Figure>$33,950.00</Figure></dd>
                </dl>
              </SectionBand>
            </BandStack>
          </div>
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[...PROJECT_STAGES, ''].map((s) => (
              <Specimen key={s || 'none'} label={s || 'No stage'}><StageStrip stage={s || null} /></Specimen>
            ))}
          </div>
        </Section>

        <Section id="timeline" note="Oldest at the top. Done steps are filled, the current one ringed, upcoming ones hollow. Long histories show the last five with “Show all”.">
          <div className="max-w-md rounded-xl border border-line bg-surface p-4">
            <Timeline steps={TRACKING} testId="design-timeline" />
          </div>
        </Section>

        <Section id="empty" note="What will appear here, how it gets here, and the one action. Filtered to nothing offers Clear filter instead.">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface">
              <EmptyState
                icon={Package}
                title="No packages on the way"
                description="Packages appear here when a vendor or carrier emails a tracking number to packages@protech."
                action={<Button onClick={say('Add package')}>Add package</Button>}
                testId="design-empty"
              />
            </div>
            <div className="rounded-xl border border-line bg-surface">
              <EmptyState title="No delivered packages match “Sonos”" onClearFilter={say('Filter cleared')} testId="design-empty-filtered" />
            </div>
          </div>
        </Section>

        <Section id="sheet" note="Choices and short forms slide up from the bottom on phones and show as a centred dialog on desktop. The confirming action is primary and last.">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setSheet('deliver')} data-testid="design-open-sheet">Open “Mark delivered”</Button>
            <Button variant="destructive" onClick={() => setSheet('delete')} data-testid="design-open-delete">Open a delete confirm</Button>
          </div>
          <BottomSheet
            open={sheet === 'deliver'}
            onOpenChange={(o) => setSheet(o ? 'deliver' : null)}
            title="Mark delivered"
            description="Sonos Amp (2) · FedEx 5507 5123 4567"
            testId="design-sheet"
            footer={<>
              <Button variant="outline" onClick={() => setSheet(null)}>Cancel</Button>
              <Button onClick={() => { setSheet(null); toast({ title: 'Marked delivered' }); }} data-testid="design-sheet-confirm">Mark delivered</Button>
            </>}
          >
            <div className="grid gap-2">
              <Label htmlFor="design-where">Where is it?</Label>
              <Input id="design-where" placeholder="Shop, shelf B" />
            </div>
          </BottomSheet>
          <BottomSheet
            open={sheet === 'delete'}
            onOpenChange={(o) => setSheet(o ? 'delete' : null)}
            title="Delete 3 packages?"
            description="Their photos are deleted too. This can’t be undone."
            footer={<>
              <Button variant="outline" onClick={() => setSheet(null)}>Keep them</Button>
              <Button variant="destructive" onClick={() => { setSheet(null); toast({ title: 'Deleted 3 packages' }); }}>Delete 3 packages</Button>
            </>}
          />
        </Section>

        <Section id="navigation" note="Place section links beside the page title on desktop. On narrow screens, open them from the title. Keep the top bar for app identity and global actions. Reserve clear glass for search and navigation. Keep buttons, selectors and menus flat. Use 14px text for labels and placeholders on both screen sizes.">
          <div className="flex items-center justify-between gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm">{section} <ChevronDown /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {['Packages', 'Returns', 'History'].map(name => <DropdownMenuItem key={name} onSelect={() => setSection(name)} aria-current={section === name ? 'page' : undefined}>{name}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
            <SearchField label="Sample search" placeholder="Search" />
            <SearchAddButton label="Add package" onClick={say('Add package')} data-testid="design-fab" />
          </div>
        </Section>

        <Section id="writing" note="Sentence case everywhere. Names before codes. Buttons are verbs. Errors say what happened and what to do.">
          <ListGroup>
            <ListRow icon={MapPin} title="“Smith residence”, not “PRJ-2418”" meta="The ID goes in the meta line" chevron={false} />
            <ListRow icon={CheckCircle2} tone="ok" title="“Add package”, not “Submit”" meta="Buttons say what they do" chevron={false} />
            <ListRow icon={TriangleAlert} tone="warn" title="“That P.O. number doesn’t look right.”" meta="“P.O. numbers are PO- and four digits.”" chevron={false} />
          </ListGroup>
        </Section>
        <p className="mt-10 max-md:mb-20 text-center text-small text-ink-muted" data-testid="design-end"><a href="#ds-catalog" className="relative text-brand-ink pointer-coarse:before:absolute before:inset-x-0 before:top-1/2 before:h-control-compact before:-translate-y-1/2">Back to component catalog</a></p>
      </div>
    </div>
  );
}
