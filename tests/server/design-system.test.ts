// The design system's foundation (D-45, docs/features/design-system.md UI-040..UI-049): the theme in client/src/index.css
// carries tokens.json's values in both themes, the pairs the spec relies on pass contrast, and the phone tabs and the
// Apps list follow each built-in role's permissions. Pure checks: no database or server.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLES, MODULES, type AccessLevel } from '@shared/modules';
import type { Me, ModuleWithLevel } from '@/lib/types';
import { buildNav, currentModule, isNavActive } from '@/shell/nav-model';
import { directionsUrl, stageTone } from '@/components/ds/job-header';

const tokens = JSON.parse(readFileSync('docs/design-system/tokens.json', 'utf8')) as { color: { tokens: Array<{ name: string; value: { light: string; dark: string } }> } };
const css = readFileSync('client/src/index.css', 'utf8');

/** The custom properties declared in the first block whose selector is exactly `selector`. */
function block(selector: string): Record<string, string> {
  const i = css.indexOf(`\n${selector} {`);
  expect(i, selector).toBeGreaterThan(-1);
  const body = css.slice(css.indexOf('{', i) + 1, css.indexOf('\n}', i));
  const out: Record<string, string> = {};
  for (const m of body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

function hslToRgb(v: string): [number, number, number] {
  const [h, s, l] = v.split(/\s+/).map((x) => parseFloat(x)) as [number, number, number];
  const S = s / 100, L = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((x) => Math.round(x * 255)) as [number, number, number];
}
const hexToRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
function luminance([r, g, b]: [number, number, number]) {
  const c = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

const actions = readFileSync('client/src/components/ui/clear-control.css', 'utf8');
const actionVars = Object.fromEntries([...actions.matchAll(/^  --(action-[a-z-]+): ([^;]+);/gm)].map(([, name, value]) => [name!, value!]));
const THEMES = { light: block(':root, .light'), dark: block('.dark') } as const;

describe('theme tokens (index.css) match docs/design-system/tokens.json', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: every colour token`, () => {
      const vars = THEMES[theme];
      for (const t of tokens.color.tokens) {
        const hex = t.value[theme];
        if (t.name.startsWith('action-')) {
          if (t.name === 'action-blue') {
            expect(hex).toBe('{sky}');
            expect(actionVars[t.name]).toBe('hsl(var(--brand-sky))');
          } else {
            expect(actionVars[t.name]).toBe(hex);
          }
          continue;
        }
        if (!hex.startsWith('#')) continue; // focus = {brand}
        const name = t.name === 'sky' ? 'brand-sky' : t.name === 'indigo' ? 'brand-indigo' : t.name;
        expect(vars[name], `--${name} (${theme})`).toBeDefined();
        const got = hslToRgb(vars[name]!);
        const want = hexToRgb(hex);
        for (let i = 0; i < 3; i++) expect(Math.abs(got[i]! - want[i]!), `--${name} (${theme}) ${got} vs ${hex}`).toBeLessThanOrEqual(1);
      }
    });
  }

  it('uses the exact logo sky for primary fills and offers increased contrast in either theme', () => {
    const white = hexToRgb(actionVars['action-label']!);
    expect(white).toEqual([255, 255, 255]);
    for (const theme of Object.values(THEMES)) {
      const sky = hslToRgb(theme['brand-sky']!);
      expect(sky).toEqual([43, 165, 247]);
      expect(contrast(sky, white)).toBeCloseTo(2.68, 2);
    }
    expect(contrast(hexToRgb(actionVars['action-contrast']!), white)).toBeGreaterThanOrEqual(4.5);
  });

  it('the shadcn names every page uses point at the tokens', () => {
    const alias = block(':root, .light, .dark');
    expect(alias).toMatchObject({
      background: 'var(--canvas)', foreground: 'var(--ink)', card: 'var(--surface)', muted: 'var(--surface-sunk)', border: 'var(--line)',
      input: 'var(--control-border)', 'muted-foreground': 'var(--ink-muted)', primary: 'var(--brand)', 'primary-foreground': 'var(--on-brand)',
      accent: 'var(--brand-soft)', 'accent-foreground': 'var(--brand-ink)', destructive: 'var(--danger)', ring: 'var(--brand)',
    });
    for (const c of ['ok', 'ok-soft', 'warn', 'warn-soft', 'danger', 'danger-soft', 'surface-sunk', 'ink-muted', 'surface', 'canvas', 'brand-soft']) {
      expect(css, `Tailwind colour ${c}`).toContain(`--color-${c}: hsl(var(--${c}));`);
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: text pairs pass contrast (4.5:1 text, 3:1 control edges)`, () => {
      const c = (name: string) => hslToRgb(THEMES[theme][name]!);
      for (const ground of ['canvas', 'surface', 'surface-sunk']) {
        for (const fg of ['ink', 'ink-muted', 'brand', 'ok', 'warn', 'danger']) expect(contrast(c(fg), c(ground)), `${fg} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(c('ink-muted'), c('surface'))).toBeGreaterThanOrEqual(5.5);
      for (const [fg, bg] of [['on-brand', 'brand'], ['brand-ink', 'brand-soft'], ['ok', 'ok-soft'], ['warn', 'warn-soft'], ['danger', 'danger-soft'], ['on-danger', 'danger']]) {
        expect(contrast(c(fg!), c(bg!)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(c('control-border'), c('surface'))).toBeGreaterThanOrEqual(3);
    });
  }
});

function me(roleKey: string): Me {
  const role = DEFAULT_ROLES.find((r) => r.key === roleKey)!;
  const access: Record<string, AccessLevel> = {};
  for (const m of MODULES) access[m.key] = role.isAdmin ? 'manage' : role.permissions[m.key as keyof typeof role.permissions] ?? 'none';
  return { id: roleKey, name: roleKey, email: `${roleKey}@x.test`, role: role.name, isAdmin: role.isAdmin, access };
}
const modulesFor = (u: Me): ModuleWithLevel[] => MODULES.filter((m) => u.access[m.key] !== 'none').map((m) => ({ ...m, level: u.access[m.key]! }));

describe('the Apps list (and the sidebar) follow the same model', () => {
  it('uses title case and keeps existing links, with one Inbox and no display app', () => {
    const admin = me('admin');
    const nav = buildNav(admin, modulesFor(admin));
    const items = nav.flatMap(g => g.items);
    for (const [path, label] of [
      ['/protrack/returns', 'Package Track'], ['/service/tickets/1', 'Service Tickets'],
      ['/layout/plans/1', 'Floor Plan Design'], ['/parking-tickets', 'Parking Tickets'],
      ['/calculator/origin', 'Speaker & Amp Calculator'],
    ] as const) {
      expect(currentModule(nav, path)?.label).toBe(label);
    }
    expect(items.filter(i => i.label === 'Inbox')).toHaveLength(1);
    expect(items.some(i => i.key === 'missioncontrol' || i.href.startsWith('/mission-control'))).toBe(false);
  });

  it('lists every module the role can open, with one Settings entry for all administration', () => {
    for (const role of ['admin', 'technician', 'project_manager', 'virtual_assistant']) {
      const u = me(role);
      const groups = buildNav(u, modulesFor(u));
      const moduleKeys = groups.flatMap((g) => g.items).filter((i) => i.testId.startsWith('nav-module-')).map((i) => i.key).sort();
      const expected = MODULES.filter((m) => u.access[m.key] !== 'none').map((m) => m.key).filter((k) => k !== 'origin' && k !== 'kgear' && k !== 'missioncontrol');
      if (u.access.origin !== 'none' || u.access.kgear !== 'none') expected.push('calculator');
      expect(moduleKeys, role).toEqual(expected.sort());
      expect(groups.some((g) => g.key === 'admin'), role).toBe(false);
      const items = groups.flatMap((g) => g.items);
      expect(items.filter(i => i.href === '/settings'), role).toHaveLength(1);
      expect(items.some(i => i.href.startsWith('/admin/') || i.href === '/job-settings'), role).toBe(false);
      for (const path of ['/admin/users', '/admin/automations', '/job-settings']) {
        expect(items.filter(i => isNavActive(i, path)).map(i => i.key)).toEqual(['settings']);
        expect(currentModule(groups, path)?.label).toBe('Settings');
      }
      expect(groups[0]!.items[0]!.href).toBe('/');
    }
    const admin = buildNav(me('admin'), modulesFor(me('admin')));
    expect(admin.find((g) => g.key === 'Finance')!.items.map((i) => i.key)).toEqual(['balances', 'invoices', 'payments', 'accounting']);
  });
});

describe('job header helpers', () => {
  it('Directions opens a driving route and keeps multiline addresses in one destination', () => {
    const url = new URL(directionsUrl('  12 Oak St\n Suite #4 & 5, Bryn Mawr   '));
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      api: '1', destination: '12 Oak St, Suite #4 & 5, Bryn Mawr', travelmode: 'driving', dir_action: 'navigate',
    });
  });
  it('stage badges: Completed is done, a stage in between is in progress, none is neutral', () => {
    expect(stageTone('Completed')).toBe('ok');
    expect(stageTone('prewire')).toBe('info');
    expect(stageTone(null)).toBe('neutral');
    expect(stageTone('Install')).toBe('neutral');
  });
});
