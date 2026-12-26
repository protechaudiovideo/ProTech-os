import { Input } from '@/components/ui/input';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiRequest } from '../lib/queryClient';
import type { ProductManual } from '@shared/schema/projects';

type Guide = { manufacturer: string; sku: string; url: string; title: string };
type Entry = Pick<ProductManual, 'name' | 'fileName' | 'fileUrl'> & { fileStatus?: string };

export function GuideLinks({ manuals, refresh, allowLinks }: { manuals: Entry[]; refresh: () => void; allowLinks: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [list, setList] = useState<Guide[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const name = (g: Guide) => [g.manufacturer, g.sku, g.title].join(' - ');
  const inspect = async (f: File) => {
    setList([]);
    try {
      if (f.size > 1_000_000) throw Error();
      const guides: Guide[] = JSON.parse(await f.text());
      if (!Array.isArray(guides) || guides.length > 500) throw Error();
      const seen = new Set(manuals.filter(m => m.fileStatus !== 'missing').map(m => m.fileUrl));
      const pending = guides.filter(g => {
        const u = new URL(g.url);
        if (u.protocol !== 'https:' || u.username || u.password || g.url.length > 1000 ||
          !g.manufacturer.trim() || !g.sku.trim() || !g.title.trim() || name(g).length > 495) throw Error();
        if (seen.has(g.url)) return false;
        seen.add(g.url);
        return true;
      });
      setList(pending);
      setStatus(pending.length + ' new guides · ' + (guides.length - pending.length) + ' already listed');
    } catch { setStatus('Choose a JSON list of manufacturer, sku, title and https url values.'); }
  };
  const apply = async () => {
    setBusy(true);
    const failed: Guide[] = [];
    for (const [i, g] of list.entries()) {
      setStatus('Adding guide ' + (i + 1) + ' of ' + list.length);
      try { await apiRequest('POST', '/api/manuals/add-link', { name: name(g), url: g.url }); }
      catch { failed.push(g); }
    }
    setStatus((list.length - failed.length) + ' added · ' + failed.length + ' failed');
    setList(failed);
    setBusy(false);
    refresh();
  };
  return <details className="text-sm">
    <summary className="cursor-pointer py-2 text-muted-foreground">Manual index and online guides</summary>
    <div className="flex gap-2 flex-wrap">
      <Button size="sm" variant="outline" onClick={() => {
        const a = document.createElement('a');
        const data = manuals.map(({name,fileName,fileStatus}) => ({name,fileName,fileStatus}));
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type:'application/json'}));
        a.download = 'ProTech manual index.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }}>Export manual index</Button>
      {allowLinks && <Button size="sm" disabled={busy} variant="outline" onClick={() => file.current?.click()}>Review guide links</Button>}
      {allowLinks && <Button size="sm" disabled={busy} variant="outline" onClick={async () => {
        setBusy(true);
        try {
          const result = await (await apiRequest('POST','/api/manuals/link-catalog',{})).json();
          setStatus(result.added + ' exact manual links added to project items.');
        } catch { setStatus('Could not link project items.'); }
        finally { setBusy(false); }
      }}>Link exact models</Button>}
    </div>
    <Input hidden type="file" ref={file} accept=".json" onChange={e => {
      const f = e.target.files?.[0];
      if (f) void inspect(f);
      e.target.value = '';
    }} />
    <p role="status">{status}</p>
    {!!list.length && !busy && allowLinks && <>
      <ul className="max-h-52 overflow-auto py-2">
        {list.map(g => <li key={g.url} className="break-words py-1">{name(g)} · <a href={g.url} target="_blank" rel="noreferrer" className="text-primary">{new URL(g.url).hostname}</a></li>)}
      </ul>
      <Button size="sm" onClick={apply}>Add reviewed guides</Button>
    </>}
  </details>;
}
