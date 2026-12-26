import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import { additions, inspectControls, inventoryFor, renderControls, unapprovedControls } from './ui-controls.mjs';

const scan = source => inspectControls(ts.createSourceFile('sample.tsx', source, ts.ScriptTarget.Latest, true));
const single = source => new Map([['pages/example.tsx', scan(source).sites]]);

test('the CRM hook must be passed to a real shared search surface, including aliased imports', () => {
  const imported = "import { SearchSurface as Lens } from '@/components/ui/design-surface';";
  assert.deepEqual([...scan(imported + " const view = <Lens variant={'crm'} />;").searches], ['crm']);
  assert.equal(scan(imported + " /* <Lens variant='crm'/> */ const view = <input />;").searches.size, 0);
  assert.equal(scan("const view = <SearchSurface variant='crm'/>;").searches.size, 0);
  assert.equal(scan("const wrap = <div data-design-search={variant ?? 'page'}/>;").forwardsVariant, true);
  assert.equal(scan("const wrap = <div data-design-search='variant'/>;").forwardsVariant, false);
});

test('flag a new local family, preserve control counts across formatting and ignore shared wrappers', () => {
  const baseline = renderControls(single('const view = <button>Open</button>'));
  assert.deepEqual(additions(single('const view = <><Button/>\n<button/></>'), baseline), []);
  assert.deepEqual(additions(single('const view = <><button/><button/></>'), baseline), [
    'pages/example.tsx · button 1 → 2 · lines 1, 1',
  ]);
  const changed = additions(single('const view = <><div role="tablist"/><select/><summary/><div role="switch"/></>'), baseline);
  assert.equal(changed.length, 4);
  assert.match(changed[0], /tablist 0 → 1/);
  assert.match(changed[3], /switch 0 → 1/);
});

test('moving raw controls to a kit or a specialist page has different consequences', () => {
  const primitive = scan('const view = <button/>');
  const controls = new Map([['components/ui/button.tsx', primitive], ['pages/unused.tsx', primitive], ['pages/layout/editor.tsx', primitive]]);
  const graph = new Set(['components/ui/button.tsx', 'pages/layout/editor.tsx']);
  const entries = inventoryFor(controls, graph);
  assert.deepEqual([...entries.keys()], ['pages/layout/editor.tsx']);
  assert.equal(additions(entries, renderControls(new Map())).length, 1);
});

test('native picker and named adapter cases remain visible without requiring replacement', () => {
  const entries = single(`
    import { fieldClass as look } from '@/components/ui/kit-styles';
    function Field() { return <><input type="file"/><input type="hidden"/><select className={look}/></> }
  `);
  assert.match(renderControls(entries), /local-Field 1, native 1, styled-select 1/);
  assert.equal(additions(entries, '').length, 0);
  assert.equal(additions(single('const view = <select className={look}/>'), '').length, 1);
});

test('a conditional input is native only when every possible type is native', () => {
  const fields = scan(`
    const picker = <input type={single ? 'radio' : 'checkbox'}/>;
    const nested = <input type={date ? 'date' : (month ? 'month' : 'week')}/>;
    const manual = <input type={scan ? 'file' : 'text'}/>;
    const unknown = <input type={single ? 'radio' : kind}/>;
  `).sites;
  assert.deepEqual(fields.get('native'), [2, 3]);
  assert.deepEqual(fields.get('input'), [4, 5]);
});

test('kit date and file fields still flag custom styling without policing standalone native controls', () => {
  const entries = single(`
    import { Input as Entry } from '@/components/ui/input';
    import { fieldClass } from '@/components/ui/kit-styles';
    const picker = <Entry type="date" className="rounded bg-white"/>;
    const chooser = <input type="file" className={cn(fieldClass, 'font-bold file:border-0')} />;
    const native = <input type="checkbox" className="rounded border bg-blue-100"/>;
  `);
  assert.match(renderControls(entries), /kit-field 1, native 3/);
  assert.deepEqual(additions(entries, ''), [
    'pages/example.tsx · field-edge 0 → 1 · lines 4',
    'pages/example.tsx · field-fill 0 → 1 · lines 4',
    'pages/example.tsx · field-font 0 → 1 · lines 5',
  ]);
});

const fields = `
  import { Input as Entry } from '@/components/ui/input';
  import { Textarea } from '@/components/ui/textarea';
  import { Select, SelectTrigger } from '@/components/ui/select';
  import { Select as Picker } from '../ui';
`;

test('kit fields and local adapters are informational until their appearance is overridden', () => {
  const standard = single(fields + `
    const view = <>
      <Entry className="min-w-0 pl-9 text-base md:text-sm" placeholder="border-2" />
      <Textarea style={{ width: 120, textAlign: 'right' }} className="resize-none text-center" />
      <Select><SelectTrigger className="[&>span]:text-xs" /></Select>
      <Picker sizeVariant="s" className={cn('num', size === 'font-bold' && 'px-3')} />
    </>
  `);
  assert.deepEqual(additions(standard, ''), []);
  assert.match(renderControls(standard), /adapter-field 1, kit-field 3/);
  const overrides = single(fields + `
    const view = <>
      <Entry className={cn('rounded-lg border border-2', active && 'md:dark:bg-[color:var(--surface)]')} />
      <Textarea className={narrow ? 'text-[11px]' : 'font-semibold text-xl'} />
      <Picker className={\`w-full \${compact ? 'border-0 bg-transparent' : ''}\`} />
      <SelectTrigger style={{ borderRadius: 4, fontFamily: 'serif', backgroundColor: 'blue' }}/>
    </>
  `);
  const changes = additions(overrides, renderControls(standard)).join('\n');
  assert.match(changes, /field-edge 0 → 2 · lines 8, 11/);
  assert.match(changes, /field-fill 0 → 2/);
  assert.match(changes, /field-font 0 → 2/);
  assert.match(changes, /field-bare 0 → 1/);
  assert.deepEqual(additions(overrides, renderControls(overrides)), []);
});

test('layout-only changes to shared native styles stay informational but a missing branch needs review', () => {
  const imports = `import { fieldClass as base, nativeSelectClass as selectBase } from '@/components/ui/kit-styles';`;
  const entries = single(imports + `
    const view = <>
      <select className={cn(selectBase, 'w-full')} />
      <input className={base + ' px-3'} />
      <textarea className={\`\${base} resize-none\`} />
    </>
  `);
  assert.match(renderControls(entries), /styled-input 1, styled-select 1, styled-textarea 1/);
  assert.deepEqual(additions(entries, ''), []);
  assert.match(additions(single(imports + 'const el = <select className={ok ? selectBase : undefined}/>'), '')[0], /select 0 → 1/);
  assert.match(additions(single(imports + 'const el = <input className={cn(base, "rounded-sm")}/>'), '')[0], /field-edge 0 → 1/);
});

test('module-level field styles expose visual overrides regardless of field count', () => {
  const field = style => single(`
    import { nativeSelectClass } from '@/components/ui/kit-styles';
    const selectClass = nativeSelectClass + '${style}';
    const view = <select className={selectClass} />;
  `);
  const baseline = renderControls(field(' w-full'));
  assert.match(baseline, /styled-select 1/);
  assert.deepEqual(additions(field(' max-w-48 text-sm'), baseline), []);
  assert.deepEqual(additions(field(' border rounded-md'), baseline), [
    'pages/example.tsx · field-edge 0 → 1 · lines 4',
  ]);
});

test('shared select adapters must keep the kit base at their definition', () => {
  const use = single("import { formSelect as trigger } from '@/pages/clean-kit'; const view = <select className={trigger}/>");
  assert.match(renderControls(use), /styled-select 1/);
  assert.deepEqual(additions(use, ''), []);
  const declaration = value => single("import { nativeSelectClass } from '@/components/ui/kit-styles'; export const formSelect = " + value);
  assert.deepEqual(additions(declaration("nativeSelectClass + ' w-full'"), ''), []);
  assert.match(additions(declaration("'rounded bg-white'"), '')[0], /field-missing-base 0 → 1/);
  assert.match(additions(declaration("cn(nativeSelectClass, 'bg-white')"), '')[0], /field-fill 0 → 1/);
});

test('a wrapper, field alias or widget role cannot hide a raw text field', () => {
  const files = new Map([
    ['components/ui/input.tsx', scan('const el = <input/>')],
    ['components/ui/entry.tsx', scan('const el = <input role="combobox"/>')],
    ['components/ds/panel.tsx', scan(fields + 'const el = <Entry className="bg-white"/>')],
    ['pages/demo.tsx', scan(fields + `
      function Search() { return <input role="combobox" /> }
      const view = <><Entry type="hidden" className="bg-white"/><input type="file"/><input type="checkbox" role="switch"/></>
    `)],
  ]);
  const entries = inventoryFor(files, new Set(files.keys()));
  assert.equal(entries.has('components/ui/input.tsx'), false);
  assert.deepEqual([...entries.get('components/ui/entry.tsx').keys()], ['input']);
  assert.deepEqual([...entries.get('components/ds/panel.tsx').keys()], ['field-fill']);
  assert.match(renderControls(entries), /combobox 1, input 1, native 2, switch 1/);
});


test('a refreshed inventory cannot authorize a private form control or bypass a kit field', () => {
  const samples = [
    'const x = <input />;', 'const x = <select />;', 'const x = <textarea />;',
    'import {Input} from "@/components/ui/input"; const x = <Input className="rounded-md"/>;',
    'const x = <input type="search"/>;',
    'const x = <input data-native-editor="pdf-text"/>;',
  ];
  for (const sample of samples) {
    const entries = single(sample);
    assert.deepEqual(additions(entries, renderControls(entries)), []);
    assert.ok(unapprovedControls(entries).length, sample);
  }
  assert.deepEqual(unapprovedControls(single('import {Input} from "@/components/ui/input"; const x = <Input />;')), []);
  assert.deepEqual(unapprovedControls(single('const x = <input type="file" />;')), []);
});

test('named native editors are limited to a single site of the expected kind', () => {
  const file = 'pages/sign/sign.tsx';
  const check = text => unapprovedControls(new Map([[file, inspectControls(ts.createSourceFile(
    file, 'const view = <>' + text + '</>', ts.ScriptTarget.Latest, true,
  )).sites]]));
  const editor = '<input data-native-editor="pdf-text" />';
  assert.deepEqual(check(editor), []);
  assert.equal(check(editor + editor).length, 1);
  assert.equal(check('<textarea data-native-editor="pdf-text"/>').length, 1);
  assert.equal(check('<input data-native-editor="material-quantity"/>').length, 1);
});

test('invisible actions are caught even in the kit and before a baseline refresh', () => {
  for (const example of [
    'const x = <button className="opacity-0 group-hover:opacity-100">Delete</button>',
    'import { Button as Remove } from "@/components/ui/button"; const x = <Remove className="hidden group-hover:flex" />',
    'const x = <Button className={cn("p-2 opacity-0", "hover:opacity-100")}/>',
    'const x = <Toast.Close className="opacity-0 group-hover:opacity-100 focus:opacity-100"/>',
    'const name = "invisible group-hover:visible"; const x = <a href="/" className={name}>Help</a>',
  ]) {
    const kit = 'components/ui/note.tsx';
    const entries = inventoryFor(new Map([[kit, scan(example)]]), new Set([kit]));
    assert.match(unapprovedControls(entries).join(''), /hover-only-action/, example);
    assert.deepEqual(additions(entries, renderControls(entries)), []);
  }
  for (const ok of [
    'const x = <Button className="hover:opacity-100">Edit</Button>',
    'const x = <button>Edit<Icon className="opacity-0 group-hover:opacity-100"/></button>',
    'const x = <button className="opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100"/>',
    'const x = <button className="hidden sm:flex"/>',
  ]) assert.deepEqual(unapprovedControls(single(ok)), [], ok);
});

test('visible native checkbox and radio accents come from the kit, independent of native range inputs', () => {
  for (const type of ['checkbox', 'radio']) {
    const tag = '<input type="' + type + '" className="size-4 dark:accent-primary"/>';
    assert.match(unapprovedControls(single('const el = ' + tag)).join(''), /field-choice-accent/);
  }
  assert.match(unapprovedControls(single('const el = <input type="checkbox" style={{accentColor: "teal"}}/>')).join(''), /field-choice-accent/);
  assert.deepEqual(unapprovedControls(single('const el = <input type="range" className="accent-brand"/>')), []);
});

test('icon actions have a name even when the icon or its import changes', () => {
  const flags = body => unapprovedControls(single(
    'import { X as Close, Trash, Loader2 } from "lucide-react"; const x = ' + body,
  ));
  for (const expr of [
    '<button><Close /></button>',
    '<Button aria-label="  ">{busy ? <Loader2/> : <Trash/>}</Button>',
    '<Link href="/archive"><span><Trash /></span></Link>',
  ]) assert.match(flags(expr).join(''), /unnamed-icon-action/, expr);
  for (const expr of [
    '<Button aria-label={name}><Close /></Button>',
    '<button aria-labelledby="remove"><Trash /></button>',
    '<Button asChild aria-label="Close"><a href="/"><Close /></a></Button>',
    '<button><Close /><span className="sr-only">Close panel</span></button>',
    '<button><Close /> {name}</button>',
    '<button {...props}><Close /></button>',
    '<button><svg><title>Remove</title></svg></button>',
  ]) assert.deepEqual(flags(expr), [], expr);
});

test('text-only commands must use the kit even when refreshing the inventory', () => {
  for (const content of [' Retry ', '{"Try again"}', '{open ? "Less" : "More"}']) {
    const kit = 'components/ui/recovery.tsx';
    const entries = inventoryFor(new Map([[kit, scan('const x = <button>' + content + '</button>')]]), new Set([kit]));
    assert.deepEqual(additions(entries, renderControls(entries)), []);
    assert.match(unapprovedControls(entries).join(''), /private-inline-command/);
  }
  for (const expr of [
    '<Button size="inline" variant="link">Retry</Button>', '<button>More <MoveDown /></button>',
    '<button>More options</button>', '<a href="/details">More</a>',
  ]) assert.deepEqual(unapprovedControls(single('const x = ' + expr)), []);
});

test('custom radio options require keyboard handling within their own group', () => {
  const issues = expr => unapprovedControls(single('const x = ' + expr)).join('');
  assert.match(issues('<div role="radiogroup"><button role="radio">One</button></div>'), /unhandled-radio-group/);
  assert.match(issues('<div onKeyDown={page}><div role={multi ? "group" : "radiogroup"}><div role="radio"/></div></div>'),
    /unhandled-radio-group/);
  for (const expr of [
    '<div role="radiogroup"><input type="radio" /></div>',
    '<div role="radiogroup"><button role="radio" onKeyDown={move} /></div>',
    '<div role="radiogroup" onKeyDown={move}><button role="radio">One</button></div>',
    '<div role="radiogroup"><RadioGroupItem value="two" /></div>',
  ]) assert.equal(issues(expr), '', expr);
});

test('a command picker must render the kit Input, including under renamed imports', () => {
  const setup = "import { Command as Palette } from 'cmdk'; import { Input as Entry } from '@/components/ui/input';";
  const primitive = setup + " const x = <Palette.Input asChild><Entry variant='embedded' /></Palette.Input>";
  assert.equal(scan(primitive).sites.has('field-command-input'), false);
  for (const jsx of [
    '<Palette.Input />',
    '<Palette.Input asChild><Other /></Palette.Input>',
    '<Palette.Input asChild={false}><Entry /></Palette.Input>',
    '<Palette.Input><Entry /></Palette.Input>',
  ]) assert.equal(scan(setup + ' const x = ' + jsx).sites.has('field-command-input'), true);
  const raw = scan("import * as C from 'cmdk'; const a = <C.Command.Input />");
  const controls = inventoryFor(new Map([['components/ui/command.tsx', raw]]), new Set(['components/ui/command.tsx']));
  assert.match(unapprovedControls(controls).join(' '), /field-command-input/);
});

test('the picker and its parent cannot put the old rectangle or separate focus outline back', () => {
  const setup = "import { CommandInput as Search } from '@/components/ui/command';";
  const result = scan(setup + ' const x = <Search className="rounded-xl focus-visible:outline-2!" />');
  assert.deepEqual(result.sites.get('kit-field'), [1]);
  assert.deepEqual(result.sites.get('field-edge'), [1]);
  assert.deepEqual(result.sites.get('field-command-override'), [1]);
  const wrap = scan('const x = <div className="[&_[cmdk-input-wrapper]]:border [&_[cmdk-input]]:bg-transparent!"/>');
  assert.deepEqual(wrap.sites.get('field-command-override'), [1]);
});

test('literal browser prompts cannot hide outside the field inventory', () => {
  const source = "prompt('Name'); window.prompt('Note'); globalThis.prompt('Name'); item.prompt(); const v = 'window.prompt()'";
  assert.deepEqual(scan(source).sites.get('field-browser-prompt'), [1, 1, 1]);
  assert.match(unapprovedControls(single(source))[0], /field-browser-prompt/);
});

test('fixed material cells use the shared editors only at the named slots', () => {
  const material = 'pages/projects-app/components/materials-table.tsx';
  const check = (fields, file = material) => {
    const source = ts.createSourceFile(file, `
      import { Input } from '@/components/ui/input';
      import { Textarea } from '@/components/ui/textarea';
      const row = <>${fields}</>;
    `, ts.ScriptTarget.Latest, true);
    return unapprovedControls(new Map([[file, inspectControls(source).sites]]));
  };
  const name = '<Textarea variant="inline-editor" data-native-editor="material-name"/>';
  const quantity = '<Input variant="inline-editor" data-native-editor="material-quantity"/>';
  assert.deepEqual(check(name + quantity), []);
  for (const fields of [name + name, '<Input variant="inline-editor"/>', '<input data-native-editor="material-quantity"/>',
    '<Input variant="inline-editor" data-native-editor="material-name"/>', '<Textarea data-native-editor="material-name"/>']) {
    assert.ok(check(fields).length);
  }
  assert.ok(check(quantity, 'pages/copy.tsx').length);
});
