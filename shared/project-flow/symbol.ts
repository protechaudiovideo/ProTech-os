import type { Device, Layer } from './model';

export const xml = (value: unknown) =>
  String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!,
    );
export const trimText = (v: string, max: number) =>
  v.length <= max ? v : v.slice(0, Math.max(max - 1, 0)).trimEnd() + '…';
export const wirePaper = '#FFFFFF';
export const inks: Record<Layer, string> = {
  video: '#2366C6',
  audio: '#8A469D',
  speaker: '#067C70',
  network: '#A65814',
  power: '#B83A48',
  control: '#5451AF',
  other: '#465971',
};
export function roleName(d: Device) {
  const n = d.name + ' ' + d.model;
  if (d.role==='receiver' && /amplifier|\bamp\b/i.test(n)) return 'Amplifier';
  if (d.role==='receiver' && /matrix|ac-mx-/i.test(n)) return 'Matrix';
  if (d.role === 'speaker') {
    if (/\b(center|centre)\b/i.test(n)) return 'Center speaker';
    if (/\b(left|front L)\b/i.test(n)) return 'Left speaker';
    if (/\b(right|front R)\b/i.test(n)) return 'Right speaker';
  }
  if (/projector|\bLS\d{4}/i.test(n)) return 'Projector';
  if (/controller|control4/i.test(n) && d.role !== 'receiver') return 'Controller';
  if (/\b(mini ?pc|nuc)\b/i.test(n)) return 'Media computer';
  return (
    {
      source: 'Source',
      speaker: 'Speaker',
      receiver: 'AV receiver',
      sub: 'Subwoofer',
      router: 'Router',
      switch: 'Network switch',
      'access-point': 'Access point',
      power: 'Power',
      control: 'Control',
      display: 'Display',
      rack: 'Rack',
      other: 'Equipment',
    }[d.role] || 'Device'
  );
}
// Remove redundant category descriptions only. The full name and exact port labels remain in the inspector.
export function shortName(d: Device): string {
  const clean = (d.name || d.model || 'Unknown device')
    .replace(/\s*\(Pair\)/gi, '')
    .replace(/\s+\d+(?:\.\d+)?[- ]channel\s+(?:AV )?receiver/i, '')
    .replace(/\s+(?:Bookshelf Speakers?|Theater Speaker|Mini PC|Controller|Subwoofer)\b/gi, '')
    .replace(/\s+Pro Cinema /i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // A qualifier alone is not a device name on a flag or beside a jack.
  if (
    /^(?:powered|active|passive|on-screen|wireless|in-wall|in-ceiling|custom|existing|client[- ]supplied|customer[- ]supplied)$/i.test(
      clean,
    )
  )
    return d.name || d.model || clean;
  return clean || d.name || d.model || 'Unknown device';
}
export function portText(label: string | null): string {
  return label?.trim() || 'Open end';
}
// Diagram symbols, deliberately abstract. They do not assert port locations.
export function symbol(d: Device, x: number, y: number, size = 48, color = '#223D54', paper = '#fff') {
  const rect = (x: number, y: number, w: number, h: number, r = 2, fill = paper) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
  const dot = (x: number, y: number, r: number, fill = paper) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
  const path = (v: string) => `<path d="${v}" fill="none"/>`;
  const line = (x: number, y: number, w: number) => path(`M${x} ${y}h${w}`);
  const holes = (n: number, fn: (i: number) => string) => Array.from({ length: n }, (_, i) => fn(i)).join('');
  let art: string;
  const role = roleName(d);
  if (role === 'Projector')
    art =
      rect(3, 15, 54, 25, 5) +
      path('M4 20H55 M11 41v1h4v-1 M45 41v1h4v-1') +
      dot(40, 28, 10) +
      dot(40, 28, 7) +
      dot(40, 28, 4, color) +
      dot(38, 26, 1, paper) +
      holes(5, (i) => line(8, 24 + i * 2.6, 13));
  else if (role === 'Media computer')
    art =
      path('M8 19l6-7h33l6 7v16H8z') +
      rect(8, 19, 45, 16, 3) +
      line(11, 22, 39) +
      rect(13, 27, 7, 3, 0) +
      rect(23, 27, 7, 3, 0) +
      dot(46, 28, 2, color) +
      line(14, 37, 4) +
      line(43, 37, 4);
  else if (role === 'Controller')
    art =
      rect(3, 17, 54, 17, 2) +
      dot(50, 26, 1.25, color) +
      holes(5, (i) => dot(10 + i * 3, 28, 0.45, color)) +
      path('M21 21h16v7H21z M10 35v1h5v-1 M45 35v1h5v-1');
  else if (d.role === 'receiver')
    art =
      rect(2, 11, 56, 28, 2) +
      line(2, 29, 56) +
      dot(11, 23, 6) +
      dot(48, 23, 7) +
      dot(48, 23, 4.5) +
      rect(20, 16, 18, 10, 1) +
      line(24, 21, 10) +
      holes(6, (i) => line(17 + i * 4.5, 34, 1.5)) +
      path('M7 40v1h6v-1 M46 40v1h6v-1');
  else if (d.role === 'speaker' && /center|centre/i.test(role))
    art = rect(2, 14, 56, 23) + [13, 30, 47].map((v) => dot(v, 25, 7) + dot(v, 25, 3, color)).join('');
  else if (d.role === 'speaker')
    art =
      rect(16, 3, 28, 44) +
      dot(30, 15, 5) +
      dot(30, 15, 2, color) +
      dot(30, 32, 10) +
      dot(30, 32, 6) +
      dot(30, 32, 3, color);
  else if (d.role === 'sub')
    art =
      rect(10, 5, 40, 39) +
      dot(30, 24, 15) +
      dot(30, 24, 11) +
      dot(30, 24, 6, color) +
      path('M14 44v2h5v-2 M41 44v2h5v-2');
  else if (d.role === 'display')
    art = rect(2, 7, 56, 34) + rect(5, 10, 50, 27, 0) + path('M25 41v3M35 41v3M20 45h20 M10 20l5-5M11 25l8-8');
  else if (d.role === 'rack')
    art = rect(10, 3, 40, 44) + holes(4, (i) => rect(14, 7 + i * 10, 32, 7, 0) + line(18, 10 + i * 10, 5));
  else if (d.role === 'router' || d.role === 'switch' || d.role === 'power')
    art =
      rect(1, 14, 58, 22) + holes(6, (i) => rect(6 + i * 8, 21, 6, 7, 0.5)) + line(7, 18, 7) + line(47, 31, 6);
  else if (d.role === 'access-point') art = dot(30, 25, 21) + dot(30, 25, 12) + dot(30, 25, 9);
  else art = rect(5, 12, 50, 27) + dot(45, 26, 4) + line(11, 20, 12) + line(11, 25, 8) + line(11, 30, 8);
  return `<g transform="translate(${x} ${y}) scale(${size / 60})" fill="none" stroke="${color}" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.65" aria-hidden="true">${art}</g>`;
}
