// Run from the app root with node --test .agents/skills/protech-frontend/scripts/check-layout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from '@playwright/test';
import { checkLayout } from './check-layout.mjs';

for (const [engine, width] of [[webkit, 393], [chromium, 1440]]) {
  test(engine.name() + ' composition checks at ' + width, async t => {
    const browser = await engine.launch(engine === chromium && process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 852 } });
    const inspect = async html => {
      await page.setContent(`<style>
        * {box-sizing:border-box}
        input,button {display:block; height:36px; font:16px sans-serif}
        [data-layout-row] {display:flex; align-items:center; gap:8px}
        [data-layout-stack] {display:flex; flex-direction:column; gap:8px}
        .le-empty,[data-empty-state],[data-layout-content] {border:1px solid; padding:38px}
      </style><main>${html}</main>`);
      return page.evaluate(checkLayout);
    };
    await t.test('a recovery page or unreachable dialog action cannot pass', async () => {
      const result = await inspect(`
        <section data-testid="page-recovery">Please reload</section>
        <div role="dialog"><div data-dialog-actions="compact">
          <button style="transform:translateX(-90px)">Cancel</button>
        </div></div>`);
      assert.equal(result.errors.length, 2);
      assert.match(result.errors.join(' '), /Offscreen dialog action: Cancel/);
    });
    const ok = { errors: [], review: [] };
    const filter = '<div data-design-search="inline"><input type="search" aria-label="Search lines"></div>';
    const add = '<div data-layout-row><input role="combobox" aria-autocomplete="list" aria-label="Add product"><button>Catalog</button></div>';
    await t.test('flags the original empty editor with a selection bar out of flow', async () => {
      const {review} = await inspect(`${filter}<div style="margin-top:6px">${add}</div>
        <div style="position:absolute; width:1px; height:1px; overflow:hidden">Select</div>
        <div class="le-empty">No lines yet</div>`);
      assert.ok(review.some(line => line.includes('Mixed search surfaces')));
      assert.ok(review.some(line => line.includes('No clearance')));
      assert.ok(review.some(line => line.includes('redundant filter')));
    });
    await t.test('allows a compact quick add next to an empty list and a focused filter with no results', async () => {
      for (const body of [
        add + '<div data-empty-state="empty">No lines yet</div>',
        filter + '<div data-empty-state="filtered">No matches</div>',
      ]) assert.deepEqual(await inspect(`<div data-layout-stack="related">${body}</div>`), ok);
    });
    await t.test('enforces declared gaps and detects overlaps and double spacing', async () => {
      for (const [key, px] of Object.entries({tight:4, related:8, group:12, section:16})) {
        const stack = (gap, margin) => `<div data-layout-stack="${key}" style="gap:${gap}px">
          ${add}<div data-layout-content style="margin-top:${margin}px">Results</div></div>`;
        assert.deepEqual(await inspect(stack(px, 0)), ok);
        assert.ok((await inspect(stack(0, 0))).errors.length);
        assert.ok((await inspect(stack(px, -px - 1))).errors.some(line => line.includes('Insufficient')));
        assert.ok((await inspect(stack(px, 8))).review.some(line => line.includes('extra spacing')));
      }
    });
    await t.test('checks the rendered edge of a card and allows inset toolbars', async () => {
      const toolbar = '<div role="toolbar"><button>Add</button></div>';
      const card = '<div data-slot="card">Summary</div>';
      assert.ok((await inspect(toolbar + card)).review.some(line => line.includes('No clearance')));
      assert.deepEqual(await inspect(`<div style="padding-bottom:8px">${toolbar}</div>${card}`), ok);
    });
    await t.test('scales the spacing contract with text and ignores out-of-flow controls', async () => {
      assert.deepEqual(await inspect(`<style>:root { font-size:24px }</style>
        <div data-layout-stack="related" style="gap:.5rem">${add}
        <button style="position:absolute">Overlay</button><div data-layout-content>Results</div></div>`), ok);
    });
    await t.test('flags repeated tools and off-center controls', async () => {
      const {review} = await inspect('<div data-layout-row><button>Add</button><button style="transform:translateY(6px)">Add</button></div>');
      assert.ok(review.some(line => line.includes('Repeated tool')));
      assert.ok(review.some(line => line.includes('vertical alignment')));
    });
    await t.test('allows separate forms, hidden controls, joined menus and full-width wrapped actions', async () => {
      assert.deepEqual(await inspect(`<form>${filter}</form><form>${add}</form>
        <div role="listbox"><div data-empty-state="filtered">No matches</div></div>
        <div data-layout-row style="flex-wrap:wrap"><button style="width:100%">Select</button>
        <button hidden style="display:none">Select</button><button>Remove</button></div>`), ok);
    });
  });
}
