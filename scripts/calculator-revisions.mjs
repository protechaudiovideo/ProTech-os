import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function calculatorRevisions() {
  const sources = JSON.parse(readFileSync(new URL('./calculator-sources.json', import.meta.url), 'utf8'));
  return Object.fromEntries(
    Object.entries(sources).map(([key, paths]) => {
      const hash = createHash('sha256');
      for (const path of paths) hash.update(readFileSync(new URL('../' + path, import.meta.url)));
      return [key, hash.digest('hex').slice(0, 16)];
    }),
  );
}
