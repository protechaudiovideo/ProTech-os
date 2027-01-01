import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

// One background download for lazy pages instead of hundreds of speculative
// requests. Pack only build outputs, never public HTML or runtime responses.
export function pageBackup(): Plugin {
  return {
    name: 'protech-page-backup',
    apply: 'build',
    enforce: 'post',
    writeBundle({ dir }, bundle) {
      if (!dir || !bundle['index.html']) return;
      const files: Record<string, string> = {};
      for (const [name, output] of Object.entries(bundle)) {
        if (!/^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(name)) continue;
        // The entry is already running. Do not preload multi-megabyte OCR data.
        if (output.type === 'chunk' && output.isEntry) continue;
        const bytes = readFileSync(join(dir, name));
        if (bytes.length <= 2 * 1024 * 1024) files['/' + name] = bytes.toString('utf8');
      }
      const archive = gzipSync(JSON.stringify(files));
      const build = createHash('sha256').update(archive).digest('hex');
      writeFileSync(join(dir, 'assets/pages-' + build + '.gz'), archive);
      const html = join(dir, 'index.html');
      writeFileSync(html, readFileSync(html, 'utf8').replace('</head>', '<meta name="protech-build" content="' + build + '"></head>'));
      console.log('Page backup:', Object.keys(files).length, 'assets,', archive.length, 'bytes');
    },
  };
}
