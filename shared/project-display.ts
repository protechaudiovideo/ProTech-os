/** Display only. Routing, source identifiers and search retain the original values. */
export function projectScope(name: string, client?: string | null) {
  const scope = name.replace(/(?:^|\s+)[(#]*P-\d+\)?(?=\s|$|[·,])/gi, ' ')
    .replace(/^[\s·—–-]+|[\s·—–-]+$/g, '').trim();
  const title = client?.trim();
  if (!title) return scope;
  if (scope.toLowerCase() === title.toLowerCase()) return '';
  if (scope.toLowerCase().startsWith(title.toLowerCase()) && /^[\s(·—–-]/.test(scope.slice(title.length))) {
    return scope.slice(title.length).replace(/^[\s(·—–-]+|[\s)]+$/g, '');
  }
  return scope;
}

type DisplayProject = {
  name: string;
  clientName?: string | null;
  displayClientName?: string | null;
  commercialName?: string | null;
  displayProjectName?: string | null;
  projectDate?: string | null;
  createdAt?: string | Date | null;
};

/** Keep the team's title ahead of any suggestion. Account for imported aliases and business names. */
export function namedScope(project: DisplayProject) {
  const names = [project.clientName, project.displayClientName, project.commercialName]
    .filter((name): name is string => !!name?.trim()).sort((a, b) => b.length - a.length);
  let scope = projectScope(project.name);
  for (const name of names) scope = projectScope(scope, name);
  return /^(?:project|new project|installation|materials(?: list)?|untitled|job|unknown project|site needs review)(?:\s+\d+)?$/i.test(scope) ? '' : scope;
}

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
export function projectDateLabel(project: Pick<DisplayProject, 'projectDate' | 'createdAt'>) {
  const value = project.projectDate || project.createdAt;
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? dateFormat.format(date) : '';
}

export function projectDisplayName(project: DisplayProject) {
  return namedScope(project) || project.displayProjectName?.trim() ||
    ['Project', projectDateLabel(project)].filter(Boolean).join(' · ');
}

type DisplayRow = Pick<DisplayProject, 'projectDate' | 'createdAt'> & { id: string; group: string; label: string };

/** Distinguish repeated scopes in a directory without using source codes or reading any unlisted records. */
export function distinctProjectLabels(rows: DisplayRow[]) {
  const labels = new Map<string, string>();
  const groups = new Map<string, DisplayRow[]>();
  for (const row of rows) {
    labels.set(row.id, row.label);
    const key = JSON.stringify([row.group, row.label]).toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id));
    const byDate = new Map<string, DisplayRow[]>();
    for (const row of group) {
      const date = projectDateLabel(row);
      const peers = byDate.get(date) ?? [];
      peers.push(row);
      byDate.set(date, peers);
    }
    for (const [date, peers] of byDate) {
      peers.forEach(({ id, label }, index) => {
        const order = peers.length > 1 ? `Project ${index + 1}` : '';
        labels.set(id, [label, !label.includes(date) && date, order].filter(Boolean).join(' · '));
      });
    }
  }
  return labels;
}

// Restrict generated labels to known trades. Never put raw product text or private notes in a heading.
const trades: [string, RegExp, RegExp][] = [
  ['Home theater', /\b(?:home )?theat(?:er|re)\b/i, /\bhome theat(?:er|re)\b/i],
  ['Network', /\b(?:network(?:ing)?|wi[- ]?fi|data)\b/i, /\b(?:routers?|access points?|network switches|network switch|wi[- ]?fi)\b/i],
  ['Audio', /\b(?:audio|music|av|a\/v|entertainment)\b/i, /\b(?:speakers?|soundbars?|subwoofers?|amplifiers?|audio|sonos)\b/i],
  ['Video', /\b(?:video|tv|av|a\/v|entertainment)\b/i, /\b(?:televisions?|tvs?|projectors?|projection screens?|oled)\b/i],
  ['Lighting', /\blighting\b/i, /\b(?:lighting|dimmers?|led strips?|led tape)\b/i],
  ['Shades', /\b(?:shades?|shading)\b/i, /\b(?:shades?|shading)\b/i],
  ['Security', /\b(?:security|cameras?|surveillance|alarm|cctv)\b/i, /\b(?:cameras?|doorbells?|nvr|alarm panel)\b/i],
  ['Access control', /\baccess control\b/i, /\b(?:door strikes?|card readers?|access control)\b/i],
  ['Automation', /\b(?:automation|control systems?)\b/i, /\b(?:automation|home controller)\b/i],
  ['Prewire', /\bpre[- ]?wir(?:e|ing)\b/i, /\bpre[- ]?wir(?:e|ing)\b/i],
];

const listFormat = new Intl.ListFormat('en-US', { style: 'short' });
export function equipmentScope(systems: string[], items: string[]) {
  let labels = trades.filter(([, system]) => systems.some(s => system.test(s))).map(([name]) => name);
  if (!labels.length) {
    for (const [name, , item] of trades) if (items.some(i => item.test(i))) labels.push(name);
  }
  if (labels.includes('Home theater')) {
    labels = labels.filter(name => name !== 'Audio' && name !== 'Video');
  }
  if (!labels.length) return '';
  const prewire = labels.at(-1) === 'Prewire';
  if (prewire) labels.pop();
  if (!labels.length) return 'Prewire';
  const names = labels.map((name, i) => i ? name.toLowerCase() : name);
  return listFormat.format(names) + (prewire ? ' prewire' : ' installation');
}
