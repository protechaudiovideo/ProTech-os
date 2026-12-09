import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, BadgeCheck, FileCheck2, ExternalLink, Image as ImageIcon, Pencil, Plus, RotateCcw, Search, ShieldAlert, Star, X } from 'lucide-react';
import {
  getGetDeviceQueryKey, getListDevicesQueryKey, useAddFavorite, useArchiveDevice, useListDevices, useRemoveFavorite,
  type Device, type ListDevicesParams,
} from '@/pages/rackbuilder/api';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ArtworkDialog } from '@/pages/rackbuilder/components/artwork/artwork-dialog';
import { DeviceFormDialog } from '@/pages/rackbuilder/components/device-form-dialog';
import { EvidenceDialog } from '@/pages/rackbuilder/components/evidence-dialog';
import { useToast } from '@/hooks/use-toast';
import { useMe } from '@/pages/rackbuilder/lib/auth';
import { artworkOf } from '@/pages/rackbuilder/lib/artwork';
import { categoryBucket } from '@/pages/rackbuilder/lib/rack/library';
import { cn } from '@/lib/utils';

const unk = <span className="text-muted-foreground/70 italic">unknown</span>;
const money = (n: number | null | undefined) => (n == null ? unk : `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const num = (n: number | null | undefined, unit = '') => (n == null ? unk : `${n}${unit}`);

export default function LibraryPage() {
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const { toast } = useToast();
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [ru, setRu] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [archiving, setArchiving] = useState<Device | null>(null);
  const [artFor, setArtFor] = useState<Device | null>(null);
  const [evidenceFor, setEvidenceFor] = useState<Device | null>(null);

  useEffect(() => { const t = setTimeout(() => setQ(qInput.trim()), 300); return () => clearTimeout(t); }, [qInput]);

  const params = useMemo<ListDevicesParams>(() => ({
    ...(q ? { q } : {}), ...(category ? { category } : {}), ...(manufacturer ? { manufacturer } : {}),
    ...(favOnly ? { favorite: true } : {}), ...(isAdmin && showArchived ? { archived: true } : {}),
  }), [q, category, manufacturer, favOnly, isAdmin, showArchived]);
  const list = useListDevices(params);
  const all = useListDevices();
  const categories = useMemo(() => Array.from(new Set((all.data ?? []).map((d) => d.category))).sort(), [all.data]);
  const manufacturers = useMemo(() => Array.from(new Set((all.data ?? []).map((d) => d.manufacturer))).sort(), [all.data]);
  const ruOptions = useMemo(() => Array.from(new Set((all.data ?? []).map((d) => d.ru).filter((x): x is number => x != null))).sort((a, b) => a - b), [all.data]);

  // RU and verified filters are client-side: the list endpoint has no parameter for them.
  const rows = useMemo(() => (list.data ?? []).filter((d) => {
    if (verifiedOnly && !d.verified) return false;
    if (ru === 'unknown') return d.ru == null;
    if (ru) return d.ru === Number(ru);
    return true;
  }), [list.data, ru, verifiedOnly]);

  const invalidate = (id?: string) => {
    qc.invalidateQueries({ queryKey: getListDevicesQueryKey() });
    if (id) qc.invalidateQueries({ queryKey: getGetDeviceQueryKey(id) });
  };
  const archive = useArchiveDevice();
  const doArchive = () => {
    if (!archiving) return;
    const d = archiving;
    archive.mutate({ id: d.id }, {
      onSuccess: () => { invalidate(d.id); toast({ title: 'Device archived', description: `${d.manufacturer} ${d.model} is hidden from new placements.` }); setArchiving(null); },
      onError: (e) => toast({ title: 'Not archived', description: e.message, variant: 'destructive' }),
    });
  };

  const filtersOn = !!(qInput || category || manufacturer || ru || favOnly || verifiedOnly || showArchived);
  const clear = () => { setQInput(''); setCategory(''); setManufacturer(''); setRu(''); setFavOnly(false); setVerifiedOnly(false); setShowArchived(false); };

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 justify-between">
        <div>
          <p className="page-eyebrow">Equipment library</p>
          <h1 className="page-title mt-1">Every device the rack can hold</h1>
          <p className="mt-1 text-sm text-muted-foreground max-w-xl">
            {isAdmin ? 'You manage this list. Blank specs stay unknown. Pricing is visible to admins only.' : 'Read-only for team members. Star what you reach for often.'}
          </p>
        </div>
        <div className="flex gap-2">
          {isAdmin && (
            <button onClick={() => { setEditing(null); setFormOpen(true); }} className="h-9 px-3 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5" data-testid="button-add-device">
              <Plus className="h-4 w-4" /> Add device
            </button>
          )}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search model, manufacturer or alias" className="field-search w-full h-9 pl-8 pr-2 rounded-md border border-input bg-background text-[13px] outline-none focus:ring-2 focus:ring-ring/40" data-testid="input-search-devices" />
        </div>
        <Sel value={manufacturer} onChange={setManufacturer} label="All manufacturers" opts={manufacturers} testId="select-manufacturer" />
        <Sel value={category} onChange={setCategory} label="All categories" opts={categories} testId="select-category" />
        <select value={ru} onChange={(e) => setRu(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-[13px]" aria-label="Rack units" data-testid="select-ru">
          <option value="">Any RU</option>
          {ruOptions.map((r) => <option key={r} value={r}>{r}U</option>)}
          <option value="unknown">RU unknown</option>
        </select>
        <Chip on={favOnly} onClick={() => setFavOnly((x) => !x)} testId="filter-fav"><Star className="h-3.5 w-3.5" /> Favorites</Chip>
        <Chip on={verifiedOnly} onClick={() => setVerifiedOnly((x) => !x)} testId="filter-verified"><BadgeCheck className="h-3.5 w-3.5" /> Verified</Chip>
        {isAdmin && <Chip on={showArchived} onClick={() => setShowArchived((x) => !x)} testId="filter-archived"><Archive className="h-3.5 w-3.5" /> Include archived</Chip>}
        {filtersOn && <button onClick={clear} className="h-9 px-2 text-[12.5px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid="button-clear-filters"><X className="h-3.5 w-3.5" /> Clear</button>}
      </div>

      <div className="mt-3 text-[12px] text-muted-foreground font-mono tnum" data-testid="text-result-count">{list.isLoading ? 'Loading' : `${rows.length} device${rows.length === 1 ? '' : 's'}`}</div>

      <div className="mt-2 list-surface border overflow-hidden">
        {list.isLoading ? (
          <div className="divide-y">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[60px] px-4 flex items-center gap-3"><div className="h-8 w-1 rounded bg-muted" /><div className="h-4 w-64 rounded bg-muted skeleton-shimmer" /><div className="ml-auto h-4 w-24 rounded bg-muted skeleton-shimmer" /></div>)}</div>
        ) : list.isError ? (
          <div className="py-14 text-center" role="alert">
            <p className="font-medium">The library did not load.</p>
            <p className="text-sm text-muted-foreground mt-1">{list.error?.message}</p>
            <button onClick={() => list.refetch()} className="mt-4 h-9 px-3 rounded-md border text-sm inline-flex items-center gap-1.5 hover:bg-muted" data-testid="button-retry-devices"><RotateCcw className="h-4 w-4" /> Retry</button>
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 text-center px-6 m-3 empty-state">
            <div className="mx-auto w-40 space-y-1 mb-5" aria-hidden>
              {[1, 2, 1].map((h, i) => <div key={i} style={{ height: h * 12 }} className="rounded-sm border border-dashed border-border" />)}
            </div>
            <p className="font-medium">{filtersOn ? 'Nothing matches these filters.' : 'The library is empty.'}</p>
            <p className="text-sm text-muted-foreground mt-1">{filtersOn ? 'Loosen a filter, or request the device.' : isAdmin ? 'Add the first device to make it placeable on racks.' : 'An admin has not added equipment yet.'}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-muted/60 text-[10.5px] uppercase tracking-[0.1em] text-muted-foreground">
                <tr>
                  <th className="w-8" />
                  <th className="text-left font-semibold px-3 py-2">Device</th>
                  <th className="text-left font-semibold px-3 py-2">Category</th>
                  <th className="text-right font-semibold px-3 py-2">RU</th>
                  <th className="text-right font-semibold px-3 py-2">Depth</th>
                  <th className="text-right font-semibold px-3 py-2">Power</th>
                  <th className="text-right font-semibold px-3 py-2">Weight</th>
                  {isAdmin && <th className="text-right font-semibold px-3 py-2">MSRP</th>}
                  {isAdmin && <th className="text-right font-semibold px-3 py-2">Cost</th>}
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((d) => <Row key={d.id} d={d} isAdmin={isAdmin} onEdit={() => { setEditing(d); setFormOpen(true); }} onArchive={() => setArchiving(d)} onArtwork={() => setArtFor(d)} onEvidence={() => setEvidenceFor(d)} onFavDone={() => invalidate(d.id)} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {isAdmin && <DeviceFormDialog open={formOpen} onOpenChange={setFormOpen} device={editing} categories={categories} manufacturers={manufacturers} />}
      {isAdmin && <ArtworkDialog device={artFor} open={!!artFor} onOpenChange={(o) => !o && setArtFor(null)} />}
      <EvidenceDialog device={evidenceFor} isAdmin={isAdmin} onOpenChange={(o) => !o && setEvidenceFor(null)} />
      <AlertDialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {archiving?.manufacturer} {archiving?.model}?</AlertDialogTitle>
            <AlertDialogDescription>It disappears from the library and editor. Rack drafts that already use it keep the placement, flagged as not found.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-archive-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); doArchive(); }} disabled={archive.isPending} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-archive-confirm">
              {archive.isPending ? 'Archiving' : 'Archive'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Row({ d, isAdmin, onEdit, onArchive, onArtwork, onEvidence, onFavDone }: { d: Device; isAdmin: boolean; onEdit: () => void; onArchive: () => void; onArtwork: () => void; onEvidence: () => void; onFavDone: () => void }) {
  const art = artworkOf(d);
  const { toast } = useToast();
  const opts = { mutation: { onSettled: onFavDone, onError: () => toast({ title: 'Favorite not updated', variant: 'destructive' as const }) } };
  const add = useAddFavorite(opts);
  const rem = useRemoveFavorite(opts);
  return (
    <tr className={cn('hover:bg-muted/40', d.archived && 'opacity-55')} data-testid={`row-device-${d.id}`}>
      <td className="pl-3">
        <button onClick={() => (d.favorite ? rem.mutate({ id: d.id }) : add.mutate({ id: d.id }))} disabled={add.isPending || rem.isPending} aria-label={d.favorite ? 'Remove favorite' : 'Add favorite'} className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-muted" data-testid={`button-fav-${d.id}`}>
          <Star className={cn('h-4 w-4', d.favorite ? 'fill-[hsl(var(--warn))] text-[hsl(var(--warn))]' : 'text-muted-foreground')} />
        </button>
      </td>
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="w-1 h-8 rounded-full shrink-0" style={{ background: `hsl(var(--cat-${categoryBucket(d.category)}))` }} />
          <div className="min-w-0">
            <div className="font-medium flex items-center gap-1.5">
              <span className="truncate">{d.model}</span>
              {d.verified ? <BadgeCheck className="h-3.5 w-3.5 text-[hsl(var(--ok))] shrink-0" aria-label="Verified" /> : <ShieldAlert className="h-3.5 w-3.5 text-muted-foreground shrink-0" aria-label="Unverified" />}
              {d.archived && <span className="text-[10.5px] uppercase tracking-wider rounded bg-muted px-1">Archived</span>}
              {d.productUrl && <a href={d.productUrl} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-primary" aria-label="Product page" data-testid={`link-product-${d.id}`}><ExternalLink className="h-3 w-3" /></a>}
            </div>
            <div className="text-[11.5px] text-muted-foreground truncate max-w-[340px]">
              {d.manufacturer}{d.aliases?.length ? ` · aka ${d.aliases.join(', ')}` : ''}
            </div>
            {art.url && <ArtThumb url={art.url} title={art.provenance ? `AI drawing (approximate) · ${art.provenance}` : 'AI drawing (approximate)'} testId={`img-artwork-${d.id}`} />}
          </div>
        </div>
      </td>
      <td className="px-3 text-muted-foreground">{d.category}</td>
      <td className="px-3 text-right font-mono tnum">{d.ru == null ? <span className="text-[hsl(var(--warn))]">?</span> : `${d.ru}U`}{d.width === 'half' ? <span className="text-muted-foreground"> ½</span> : null}</td>
      <td className="px-3 text-right font-mono tnum">{num(d.depthIn, '"')}</td>
      <td className="px-3 text-right font-mono tnum">{num(d.watts, 'W')}</td>
      <td className="px-3 text-right font-mono tnum">{num(d.weightLb, ' lb')}</td>
      {isAdmin && <td className="px-3 text-right font-mono tnum">{money(d.msrp)}</td>}
      {isAdmin && <td className="px-3 text-right font-mono tnum">{money(d.dealerCost)}</td>}
      <td className="pr-3 text-right whitespace-nowrap">
        <button onClick={onEvidence} aria-label="Verification evidence" title="Verification evidence" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-muted" data-testid={`button-evidence-${d.id}`}><FileCheck2 className="h-3.5 w-3.5" /></button>
        {isAdmin && (
          <>
            <button onClick={onArtwork} aria-label="Front panel artwork" title="Front panel artwork" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-muted" data-testid={`button-artwork-${d.id}`}><ImageIcon className="h-3.5 w-3.5" /></button>
            <button onClick={onEdit} aria-label="Edit" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-muted" data-testid={`button-edit-${d.id}`}><Pencil className="h-3.5 w-3.5" /></button>
            {!d.archived && <button onClick={onArchive} aria-label="Archive" className="h-8 w-8 inline-flex items-center justify-center rounded hover:bg-destructive/10 hover:text-destructive" data-testid={`button-archive-${d.id}`}><Archive className="h-3.5 w-3.5" /></button>}
          </>
        )}
      </td>
    </tr>
  );
}

function Sel({ value, onChange, label, opts, testId }: { value: string; onChange: (v: string) => void; label: string; opts: string[]; testId: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 max-w-[180px] rounded-md border border-input bg-background px-2 text-[13px]" aria-label={label} data-testid={testId}>
      <option value="">{label}</option>
      {opts.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
function Chip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: ReactNode; testId: string }) {
  return (
    <button onClick={onClick} aria-pressed={on} className={cn('h-9 px-3 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5', on ? 'bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_hsl(var(--primary)/.35)]' : 'btn-plain text-muted-foreground hover:text-foreground')} data-testid={testId}>
      {children}
    </button>
  );
}

function ArtThumb({ url, title, testId }: { url: string; title: string; testId: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={url} alt="Front panel drawing" title={title} loading="lazy" onError={() => setFailed(true)} className="mt-1 h-5 w-[180px] object-contain object-left rounded-[2px] bg-[hsl(222_14%_12%)]" data-testid={testId} />;
}
