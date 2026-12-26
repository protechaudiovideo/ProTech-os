import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { compare, scan } from './check-controls.mjs';

const example = 'pages/example.tsx';
const component = 'components/ui/button.tsx';
const files = src => new Map([[example, src], [component, 'export function Button() { return <button/> }']]);
const inspect = src => scan(files(src));
const keyList = src => inspect(src).map(s => s.key);
const allow = sites => ({ [example]: sites.map(s => [s.key, ...s.rules]) });

test('all native controls are checked even with shared classes, template wrappers or special input types', () => {
  const result = keyList('function Edit(){ return <><button/><select className={nativeSelectClass}/><textarea/>' +
    '<input type="checkbox"/><input type="file"/><div role="button"/><dialog/></> }');
  assert.deepEqual(result, ['Edit raw button', 'Edit raw select', 'Edit raw textarea', 'Edit raw input "checkbox"',
    'Edit raw input "file"', 'Edit raw role=button', 'Edit raw dialog']);
  assert.deepEqual(keyList('const As = custom ? Link : "button"; const x = <As/>; React.createElement("select"); document.createElement("input")'),
    ['module raw button','module raw select','module raw input default']);
});

test('new local controls, primitive dependencies and controls outside the import graph all require review', () => {
  const result = scan(new Map([
    ['pages/unlinked.tsx', 'export const IconBtn = () => null; function CustomButton() { return <button/> }'],
    ['pages/wrapper.tsx', 'import * as SelectPrimitive from "@radix-ui/react-select"; export class Select {}'],
    ['components/ds/tags.tsx', 'export function Badge(){ return <button/> }'],
  ]));
  assert.deepEqual(result.map(r => r.key), ['local IconBtn','local CustomButton','CustomButton raw button',
    'module primitive import @radix-ui/react-select','local Select']);
  assert.equal(result[0].file, 'pages/unlinked.tsx');
});

test('import aliases, barrels, namespaces, local aliases and indirect constants resolve to their owning control', () => {
  const tree = files('import {Save as Action} from "./barrel"; import * as UI from "@/components/ui/button";' +
    'import { size } from "./styles"; const SaveNow = Action; const props = {className: size};' +
    'const app = <><Action className={cn("md:h-9", bad && "rounded-full", {"text-rose-600": warn})}/>' +
    '<UI.Button style={{fontFamily:"serif",height:8,marginTop:4}}/><SaveNow {...props}/></>');
  tree.set('pages/barrel.ts','export { Button as Save } from "@/components/ui/button"');
  tree.set('pages/styles.ts','export const size = cond ? "px-2" : "hover:bg-red-500!"');
  const issues = scan(tree);
  assert.deepEqual(issues.map(s => s.rules), [['md:h-9','rounded-full','text-rose-600'],['font-family="serif"','height=8'],['hover:bg-red-500!', 'px-2']]);
  assert.ok(issues.every(v => v.key === 'module Button appearance'));
});

test('responsive constraints, layout, labels and variant props remain usable', () => {
  assert.deepEqual(inspect('import { Button as Submit } from "@/components/ui/button";' +
    'const x = <Submit variant="outline" size="sm" className="w-full flex-1 gap-2 mt-1 sm:w-auto justify-start text-left" ' +
    'aria-label="rounded-full h-9" style={{ gridColumn: 2 }}>bg-red-400</Submit>'), []);
  const flags = inspect('import { ChoiceField as Picker } from "@/components/ui/choice-field";' +
    'const x = <><Picker className="w-32 h-8"/><Input className="md:!bg-transparent"/><CheckboxField className="dark:border-2"/></>');
  assert.deepEqual(flags.map(x => x.rules), [['h-8'],['md:!bg-transparent'],['dark:border-2']]);
});

test('page CSS targeting standard controls, data hooks and class names cannot hide unreviewed paint or geometry', () => {
  const tree = files('import { Button as Action } from "@/components/ui/button"; const x = <Action className="review"/>');
  tree.set('pages/app.css', '.review { font-size: 15px; margin: 2px } .unrelated{color:red} @media screen { .page > button {height: 20px} } [data-clear-control] { @apply bg-red-500; }');
  tree.set('components/ui/styles.css','button { color: blue }');
  assert.deepEqual(scan(tree).map(s => s.rules), [['font-size=15px'],['height=20px'],['bg-red-500']]);
});

test('a scoped record cannot authorize new controls, new rules, moved owners or copied exceptions', () => {
  const current = 'function Owner(){return <button data-testid="action" className="min-h-10 rounded-xl"/>}';
  const old = inspect(current);
  const ledger = allow(old);
  assert.equal(compare(inspect('\n\n'+current), ledger).additions.length,0);
  for (const changed of [current.replace('Owner','Other'),current.replace('action','other'),current.replace('min-h-10','h-12')]) {
    assert.ok(compare(inspect(changed), ledger).additions.length);
  }
  assert.equal(compare(old.concat(old), ledger).additions.length,2);
  assert.equal(compare(old.map(site => ({...site,file:'pages/other.tsx'})), ledger).additions.length,2);
  const cleaned = inspect(current.replace('min-h-10 ', ''));
  assert.deepEqual(compare(cleaned, ledger).reduced, { [example]: allow(cleaned)[example].sort() });
  assert.equal(compare(old, compare(cleaned,ledger).reduced).additions.length,1);
  assert.throws(() => compare(old, {}, [{file:example,site:[old[0].key]}]), /Missing exception reason/);
});

test('declaration order cannot consume a credit reserved for a second retained style', () => {
  const old = inspect('const x = <><Button className="h-9 rounded"/><Button className="h-9 text-sm"/></>');
  const now = inspect('const x = <><Button className="h-9"/><Button className="rounded"/></>');
  const reduced = compare(now,allow(old));
  assert.equal(reduced.additions.length,0);
  assert.equal(compare(old,reduced.reduced).additions.length,2);
});

test('HTML table, aliased element factories, and custom hooks retain source identity', () => {
  const found = keyList('import {createElement as h} from "react"; h("table"); function CustomSelect(){ return <select/> }');
  assert.deepEqual(found,['module raw table','local CustomSelect','CustomSelect raw select']);
  const before = inspect('const x = <Button className="h-10">Save</Button>');
  const after = inspect('const x = <Button className="h-10">Other</Button>');
  assert.equal(compare(after,allow(before)).additions.length,1);
});

test('the CLI enforces the checked tree without Git metadata and pruning can only retire debt', t => {
  const cwd = mkdtempSync(join(tmpdir(),'protech-controls-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const source = join(cwd,'client/src',example);
  const ledger = join(cwd,'scripts/control-debt.json');
  mkdirSync(join(cwd,'client/src/pages'),{recursive:true});
  mkdirSync(join(cwd,'scripts'));
  const run = (...args) => spawnSync(process.execPath,[resolve('scripts/check-controls.mjs'),...args],{cwd,encoding:'utf8'});
  writeFileSync(ledger, '{}\n');
  writeFileSync(source, 'const bad = <input type="date"/>');
  const blocked = run('--prune');
  assert.equal(blocked.status,1);
  assert.match(blocked.stderr,/pages\/example.tsx:1.*raw input/);
  assert.equal(readFileSync(ledger,'utf8'),'{}\n');
  writeFileSync(ledger,JSON.stringify(allow(inspect('const bad = <input type="date"/>'))));
  writeFileSync(source,'const safe = <Input type="date"/>');
  assert.equal(run().status,1);
  assert.equal(run('--prune').status,0);
  assert.equal(run().status,0);
  writeFileSync(source, 'const bad = <input type="date"/>');
  assert.equal(run().status,1);
});
