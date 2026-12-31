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
