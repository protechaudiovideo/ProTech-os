// Pass directly to Playwright's page.evaluate. Keep all helpers in this function.
// Contract failures block inspection. Ambiguous composition needs a visual review.
export function checkLayout() {
  const errors = new Set(), review = new Set();
  const box = el => el.getBoundingClientRect();
  const name = el => el.getAttribute('aria-label') || el.dataset.testid || el.id ||
    el.tagName + '@' + Math.round(box(el).x) + ',' + Math.round(box(el).y);
  const visible = el => {
    const r = box(el);
    if (r.width <= 1 || r.height <= 1 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth ||
        el.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const css = getComputedStyle(el);
    return css.visibility === 'visible' && css.opacity !== '0';
  };
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  if (document.querySelector('[data-testid="page-recovery"]'))
    errors.add('Page error boundary rendered instead of the target screen');
  for (const footer of shown(document, '[data-dialog-actions]')) {
    const pane = footer.closest('[role=dialog],[role=alertdialog]') || footer;
    const region = box(pane);
    for (const action of footer.querySelectorAll('button,a[href]')) {
      const bounds = box(action);
      if (bounds.width && (bounds.left < Math.max(0, region.left) - 1 ||
          bounds.right > Math.min(innerWidth, region.right) + 1))
        errors.add('Offscreen dialog action: ' + (action.innerText.trim() || name(action)));
    }
  }
  const controls = 'button,a[href],input,select,textarea,[role=button],[role=combobox]';
  const row = '[data-layout-row],[role=toolbar]';
  const flow = el => visible(el) && !['absolute','fixed'].includes(getComputedStyle(el).position);
  // The shared Tailwind rhythm scales with root text size (one step is .25rem).
  const step = parseFloat(getComputedStyle(document.documentElement).fontSize) / 4;
  const steps = { tight: 1, related: 2, group: 3, section: 4 };
  for (const stack of shown(document, '[data-layout-stack]')) {
    const gap = steps[stack.dataset.layoutStack] * step;
    const css = getComputedStyle(stack);
    const declared = parseFloat(css.rowGap);
    if (!css.display.includes('flex') || css.flexDirection !== 'column' ||
        !Number.isFinite(gap) || !Number.isFinite(declared) || Math.abs(declared - gap) > 1)
      errors.add('Unexpected stack layout or row gap in ' + name(stack));
    const children = [...stack.children].filter(flow);
    for (let i = 1; i < children.length; i++) {
      const top = children[i-1], next = children[i];
      if ([top, next].some(el => getComputedStyle(el).position === 'sticky')) continue;
      const actual = box(next).top - box(top).bottom;
      if (actual < gap - 1) errors.add('Insufficient stack gap before ' + name(next) + ' (' + Math.round(actual) + 'px)');
      if (actual > gap + 1 && css.justifyContent !== 'space-between')
        review.add('Check extra spacing before ' + name(next) + ' (' + Math.round(actual) + 'px)');
    }
  }

  for (const group of shown(document, row)) {
    const seen = new Set();
    for (const item of shown(group, 'button,a[href],[role=button]').filter(el => el.closest(row) === group)) {
      const label = (item.getAttribute('aria-label') || item.innerText || '').trim().replace(/\s+/g, ' ');
      if (label && seen.has(label)) review.add('Repeated tool "' + label + '" in ' + name(group));
      seen.add(label);
    }
    const children = [...group.children].filter(flow);
    for (let i = 1; i < children.length; i++) {
      const a = box(children[i-1]), b = box(children[i]);
      if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 2) continue; // wrapping
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1)
        review.add('Overlapping controls in ' + name(group));
      if (Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) > 1)
        review.add('Check vertical alignment in ' + name(group));
    }
  }

  const scope = el => el.closest('dialog,[role=dialog],[role=menu],[role=listbox],form,section,aside,main');
  const searches = shown(document, [
    'input[type=search]', 'input[role=searchbox]', 'input[role=combobox][aria-autocomplete]', '[data-design-search] input',
    'input[placeholder^="Search" i]', 'input[placeholder^="Find " i]', 'input[placeholder^="Filter" i]',
  ].join(','));
  for (const [i, first] of searches.entries()) {
    for (const second of searches.slice(i+1)) {
      if (scope(first) !== scope(second)) continue;
      const a = box(first), b = box(second);
      const dx = Math.max(b.left - a.right, a.left - b.right);
      const dy = Math.max(b.top - a.bottom, a.top - b.bottom);
      if (dx > 4 * step || dy > 4 * step || (dx > 0 && dy > 0)) continue;
      const pair = name(first) + ' / ' + name(second);
      if (!!first.closest('[data-design-search]') !== !!second.closest('[data-design-search]'))
        review.add('Mixed search surfaces: ' + pair);
      else if (name(first) === name(second)) review.add('Duplicate search: ' + pair);
      if (Math.abs(a.height - b.height) > 1 || getComputedStyle(first).fontSize !== getComputedStyle(second).fontSize)
        review.add('Check adjacent search sizes: ' + pair);
    }
  }

  // Measure from the exposed control edge. Skip hidden
  // selection rows, joined tables and popovers attached to a field.
  const empty = '[data-empty-state],.le-empty,[data-testid$="-empty"]';
  for (const panel of shown(document, empty + ',[data-layout-content],[data-slot=card]')) {
    if (panel.matches(controls) || panel.closest('table,[role=listbox],[role=menu]')) continue;
    let prev = panel.previousElementSibling;
    while (prev && !flow(prev)) prev = prev.previousElementSibling;
    const targets = !prev ? [] : prev.matches(controls) ? [prev] : shown(prev, controls);
    const edge = box(panel);
    for (const control of targets) {
      const r = box(control);
      if (r.left >= edge.right || r.right <= edge.left || r.top >= edge.top) continue;
      if (edge.top - r.bottom < 0.5 && (control.closest(row) || control.matches('input,textarea,select,[role=combobox]')))
        review.add('No clearance between ' + name(control) + ' and ' + name(panel));
    }
    if (!panel.matches(empty) || panel.dataset.emptyState === 'filtered' || panel.querySelector('button[data-testid$="-clear"]')) continue;
    // A compact lookup and an optional selection toolbar can intervene.
    for (const input of searches) {
      if (input.value || input.matches('[role=combobox]') || scope(panel) !== scope(input)) continue;
      const r = box(input);
      if (r.bottom <= edge.top && edge.top - r.bottom <= 24 * step && r.right > edge.left && r.left < edge.right)
        review.add('Check redundant filter above empty content: ' + name(input));
    }
  }
  return { errors: [...errors], review: [...review] };
}
