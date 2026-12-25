import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import { additions, inspectControls, inventoryFor, renderControls } from './ui-controls.mjs';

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
