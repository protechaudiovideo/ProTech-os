import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutFindings } from './layout-rules.mjs';
const scan = jsx => layoutFindings('client/src/pages/test.tsx', 'const page = <>\n' + jsx + '</>');
test('new local stacks, rows, conflicting footer widths and duplicated search surfaces fail', () => {
  const findings = scan(`
    <div className="min-w-0 flex-col gap-2 flex" />
    <div className="flex flex-wrap items-center gap-1"/>
    <LayoutStack className="gap-y-6" />
    <DialogFooter className="max-md:flex-row" />
    <Input type={'search'} />
    <SearchSurface><SearchField label="Search jobs" /></SearchSurface>
  `);
  assert.deepEqual(findings.map(([,line]) => line), [3,4,5,6,7,8]);
});
test('shared layout, custom canvas placement and unrelated forms are allowed', () => {
  assert.deepEqual(scan(`
    <LayoutStack space="group"><LayoutRow><SearchField label="Filter" /></LayoutRow></LayoutStack>
    <DialogFooter layout="compact"/><Input type="text"/>
    <div className="absolute flex gap-2 items-center" />
    {/* <Input type="search" /> */}
  `), []);
});

test('dock creation has one shared plus while other actions retain their labels', () => {
  for (const tag of ['PageTools', 'PilotHeader']) {
    const dock = action => scan(`<${tag} search={<SearchField />} action={${action}} />`);
    assert.equal(dock('<Button><Plus />New rack</Button>').length, 1);
    assert.equal(dock('<Button asChild><Link><FilePlus2 />New</Link></Button>').length, 1);
    assert.deepEqual(dock('<SearchAddButton label="New rack" />'), []);
    assert.deepEqual(dock('<Button><ScanLine />Scan</Button>'), []);
  }
  assert.deepEqual(scan('<PageTools action={<Button><Plus />New rack</Button>} />'), []);
});

test('page controls inherit shared motion while gestures and token references remain available', () => {
  const issues = scan(`
    <Button className={cn('active:duration-200', extra)} />
    <SelectContent className="duration-[.2s]" />
    <Input style={{transition: 'background 125ms ease'}} />
    <SheetContent style={{animationDuration: "0.4s"}} />
    <PopoverContent className="duration-(--pt-menu-enter)" />
    <Switch style={{ transitionDuration: 'var(--pt-selection-enter)' }} />
    <canvas style={{transition: 'opacity 100ms'}} />
  `);
  assert.deepEqual(issues.map(([key]) => key), ['Button','SelectContent','Input','SheetContent']
    .map(tag => 'Layout: use the shared motion timing on ' + tag));
});
