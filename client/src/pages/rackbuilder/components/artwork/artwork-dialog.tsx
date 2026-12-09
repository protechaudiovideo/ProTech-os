import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ExternalLink, Globe, ImageUp, Info, Loader2, RotateCcw, Sparkles } from 'lucide-react';
import {
  getGetArtworkJobQueryKey, getGetDeviceQueryKey, getListDevicesQueryKey, useAcceptArtworkJob, useCacheArtworkCandidate,
  useCreateArtworkJob, useFindArtworkCandidates, useGetArtworkJob, type Asset, type Device,
} from '@/pages/rackbuilder/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DeviceFace } from '@/pages/rackbuilder/components/rack/device-face';
import { useToast } from '@/hooks/use-toast';
import { artworkOf } from '@/pages/rackbuilder/lib/artwork';
import { errMessage } from '@/pages/rackbuilder/lib/projects/adapters';
import { modelFromDevice } from '@/pages/rackbuilder/lib/rack/library';
import { PHOTO_TYPES, checkFile, uploadAsset } from '@/pages/rackbuilder/lib/upload';
import { cn } from '@/lib/utils';

const OFFICIAL = /(^|\.)(snapav\.com|snapone\.com|ui\.com|store\.ui\.com)$/i;
const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };

/** Admin-only: reference photo -> asynchronous AI front-panel drawing -> explicit accept. */
export function ArtworkDialog({ device, open, onOpenChange }: { device: Device | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<'url' | 'upload'>('url');
  const [url, setUrl] = useState('');
  const [candidates, setCandidates] = useState<{ sourceUrl: string; list: string[] } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [uploading, setUploading] = useState(false);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const find = useFindArtworkCandidates();
  const cache = useCacheArtworkCandidate();
  const create = useCreateArtworkJob();
  const accept = useAcceptArtworkJob();

  useEffect(() => {
    if (!open || !device) return;
    setTab('url'); setUrl(device.productUrl ?? ''); setCandidates(null); setPicked(null); setBlocked(null);
    setAsset(null); setFileErr(null); setJobId(null); setCreateErr(null); requestKey.current = null;
    // Reset only when opened for a different device.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, device?.id]);

  const jobQ = useGetArtworkJob(jobId ?? '', {
    query: {
      enabled: !!jobId,
      queryKey: getGetArtworkJobQueryKey(jobId ?? ''),
      refetchInterval: (query) => { const s = query.state.data?.status; return s === 'succeeded' || s === 'failed' ? false : 2500; },
    },
  });
  const job = jobQ.data;

  if (!device) return null;
  const current = artworkOf(device);
  const host = hostOf(url.trim());
  const urlOk = !!host && OFFICIAL.test(host);
  const running = !!jobId && (!job || job.status === 'pending' || job.status === 'running');

  const lookup = () => {
    setBlocked(null); setCandidates(null); setPicked(null);
    find.mutate({ data: { url: url.trim() } }, {
      onSuccess: (r) => { setCandidates({ sourceUrl: r.sourceUrl, list: r.candidates }); if (!r.candidates.length) setBlocked('No product images were found on that page.'); },
      onError: (e) => setBlocked(errMessage(e)),
    });
  };
  const useCandidate = () => {
    if (!candidates || !picked) return;
    cache.mutate({ data: { sourceUrl: candidates.sourceUrl, imageUrl: picked } }, {
      onSuccess: (a) => { setAsset(a); setJobId(null); requestKey.current = null; },
      onError: (e) => setBlocked(`${errMessage(e)} Upload a photo instead.`),
    });
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const c = checkFile(f, PHOTO_TYPES);
    if ('error' in c) { setFileErr(c.error); return; }
    setFileErr(null); setUploading(true);
    try { const a = await uploadAsset(f, c.type); setAsset(a); setJobId(null); requestKey.current = null; }
    catch (e) { setFileErr(errMessage(e)); }
    finally { setUploading(false); }
  };

  /** fresh=false reuses the idempotency key (transport retry); fresh=true starts a new billed attempt. */
  const generate = (fresh: boolean) => {
    if (!asset) return;
    if (fresh || !requestKey.current) requestKey.current = crypto.randomUUID();
    setCreateErr(null);
    create.mutate({ id: device.id, data: { assetId: asset.id, requestKey: requestKey.current } }, {
      onSuccess: (j) => { setJobId(j.id); qc.setQueryData(getGetArtworkJobQueryKey(j.id), j); },
      onError: (e) => setCreateErr(errMessage(e)),
    });
  };
  const doAccept = () => {
    if (!job) return;
    accept.mutate({ id: job.id }, {
      onSuccess: (j) => {
        qc.setQueryData(getGetArtworkJobQueryKey(j.id), j);
        qc.invalidateQueries({ queryKey: getListDevicesQueryKey() });
        qc.invalidateQueries({ queryKey: getGetDeviceQueryKey(device.id) });
        toast({ title: 'Artwork accepted', description: 'New placements show this drawing. Saved rack versions keep their original snapshot.' });
        onOpenChange(false);
      },
      onError: (e) => toast({ title: 'Not accepted', description: errMessage(e), variant: 'destructive' }),
    });
  };

  const previewModel = { ...modelFromDevice(device), artworkUrl: job?.artworkUrl ?? null };
  const ru = Math.max(1, device.ru ?? 1);

  return (
    <Dialog open={open} onOpenChange={(o) => !accept.isPending && onOpenChange(o)}>
      <DialogContent className="max-w-3xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Front panel artwork</DialogTitle>
          <DialogDescription>{device.manufacturer} {device.model}. Start from an official product photo. Devices without a reference photo keep the schematic face.</DialogDescription>
        </DialogHeader>

        {current.url && (
          <div className="rounded-[10px] border p-3 bg-muted/30" data-testid="panel-current-artwork">
            <p className="text-[11.5px] font-medium text-muted-foreground">Current accepted drawing</p>
            <img src={current.url} alt="Current front panel drawing" className="mt-1.5 w-full max-h-20 object-contain rounded bg-[hsl(222_14%_12%)]" />
            {current.provenance && <p className="mt-1 text-[11px] text-muted-foreground truncate">Source: {current.provenance}</p>}
          </div>
        )}

        <section>
          <p className="text-[12.5px] font-semibold">1. Reference photo</p>
          <div className="seg text-[12.5px] mt-2" role="tablist">
            <button role="tab" aria-selected={tab === 'url'} onClick={() => setTab('url')} className={cn('h-7 px-2.5 inline-flex items-center gap-1', tab === 'url' ? 'seg-on font-medium' : 'text-muted-foreground')} data-testid="tab-artwork-url"><Globe className="h-3.5 w-3.5" /> Product page</button>
            <button role="tab" aria-selected={tab === 'upload'} onClick={() => setTab('upload')} className={cn('h-7 px-2.5 inline-flex items-center gap-1', tab === 'upload' ? 'seg-on font-medium' : 'text-muted-foreground')} data-testid="tab-artwork-upload"><ImageUp className="h-3.5 w-3.5" /> Upload photo</button>
          </div>

          <div className="mt-2 rounded-[8px] bg-muted/50 p-2.5 text-[11.5px] text-muted-foreground" data-testid="text-photo-guidance">
            <span className="font-medium text-foreground">Best results:</span> one device only, shot straight-on from the front, high resolution, evenly lit, no rack ears cropped, no angled or lifestyle shots.
          </div>
          {tab === 'url' ? (
            <div className="mt-3">
              <div className="flex gap-2">
                <input value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2048} placeholder="https://www.snapone.com/..." className="flex-1 h-9 rounded-[8px] border border-input bg-card px-2.5 text-[13px]" data-testid="input-artwork-url" />
                <button onClick={lookup} disabled={!urlOk || find.isPending} className="h-9 px-3 rounded-[8px] btn-plain text-[12.5px] font-medium disabled:opacity-45 inline-flex items-center gap-1.5" data-testid="button-find-candidates">{find.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Find images</button>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">Official SnapAV, Snap One and UniFi product pages only.{url.trim() && !urlOk ? ' This address is not on the allowed list.' : ''}</p>
              {blocked && (
                <div className="mt-2 rounded-[8px] border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.08)] p-2.5 text-[12px]" role="alert" data-testid="text-candidates-blocked">
                  {blocked} <button className="text-primary font-medium" onClick={() => setTab('upload')} data-testid="button-fallback-upload">Upload a photo</button>
                </div>
              )}
              {candidates && candidates.list.length > 0 && (
                <>
                  <div className="mt-3 grid grid-cols-3 sm:grid-cols-4 gap-2" role="listbox" aria-label="Candidate images">
                    {candidates.list.map((c, i) => (
                      <button key={c} role="option" aria-selected={picked === c} onClick={() => setPicked(c)} className={cn('aspect-[4/3] rounded-[8px] border bg-card p-1 overflow-hidden', picked === c ? 'ring-2 ring-primary border-primary' : 'hover:border-foreground/30')} data-testid={`button-candidate-${i}`}>
                        <img src={c} alt={`Candidate ${i + 1}`} loading="lazy" className="h-full w-full object-contain" />
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <a href={candidates.sourceUrl} target="_blank" rel="noreferrer" className="text-[11px] text-muted-foreground hover:text-primary inline-flex items-center gap-1 truncate" data-testid="link-candidate-source"><ExternalLink className="h-3 w-3" /> {hostOf(candidates.sourceUrl)}</a>
                    <button onClick={useCandidate} disabled={!picked || cache.isPending} className="h-8 px-3 rounded-[8px] btn-primary text-[12.5px] font-medium disabled:opacity-45" data-testid="button-use-candidate">{cache.isPending ? 'Saving' : 'Use this image'}</button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="mt-3">
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} data-testid="input-artwork-file" />
              <button onClick={() => fileRef.current?.click()} disabled={uploading} className="w-full rounded-[10px] border border-dashed p-5 text-[13px] text-muted-foreground hover:bg-muted/40 inline-flex items-center justify-center gap-2" data-testid="button-choose-photo">
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageUp className="h-4 w-4" />} {uploading ? 'Uploading' : 'Choose a straight-on front photo (PNG, JPEG, WebP, 10 MB max)'}
              </button>
              {fileErr && <p className="mt-1.5 text-[12px] text-destructive" role="alert">{fileErr}</p>}
            </div>
          )}
        </section>

        {asset && (
          <section className="border-t pt-4">
            <p className="text-[12.5px] font-semibold">2. Generate drawing</p>
            <div className="mt-2 rounded-[10px] border bg-accent/40 p-3 text-[12px] space-y-1.5" data-testid="panel-artwork-disclaimer">
              <p className="flex gap-2"><Info className="h-3.5 w-3.5 mt-0.5 shrink-0 text-primary" /> Generating uses Replit AI credits billed to this workspace. Retrying a failed job is a new billed attempt.</p>
              <p className="flex gap-2"><AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[hsl(var(--warn))]" /> The drawing is an approximate illustration for layout only. Ports, printed text, logos and branding may be wrong or invented, so review every label before accepting. RU, depth and power always come from the verified library fields, never from the image.</p>
            </div>

            <div className="mt-3 grid sm:grid-cols-2 gap-3">
              <figure className="rounded-[10px] border p-2">
                <figcaption className="text-[11px] text-muted-foreground mb-1">Original reference</figcaption>
                <img src={asset.url} alt="Reference photo" className="w-full h-40 object-contain rounded bg-muted/40" data-testid="img-artwork-reference" />
                {asset.sourceUrl && <a href={asset.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 text-[10.5px] text-muted-foreground hover:text-primary inline-flex items-center gap-1 truncate max-w-full"><ExternalLink className="h-3 w-3" /> {hostOf(asset.sourceUrl)}</a>}
              </figure>
              <figure className="rounded-[10px] border p-2">
                <figcaption className="text-[11px] text-muted-foreground mb-1">AI drawing</figcaption>
                {job?.status === 'succeeded' && job.artworkUrl ? (
                  <img src={job.artworkUrl} alt="Generated front panel drawing" className="w-full h-40 object-contain rounded bg-[hsl(222_14%_12%)]" data-testid="img-artwork-generated" />
                ) : running ? (
                  <div className="h-40 rounded skeleton-shimmer flex items-center justify-center text-[12px] text-muted-foreground" role="status" data-testid="status-artwork-job">{job?.status === 'running' ? 'Drawing the panel' : 'Queued'}</div>
                ) : (
                  <div className="h-40 rounded bg-muted/40 flex items-center justify-center text-[12px] text-muted-foreground text-center px-4">{job?.status === 'failed' ? 'Generation failed' : 'Not generated yet'}</div>
                )}
              </figure>
            </div>

            {job?.status === 'succeeded' && job.artworkUrl && (
              <div className="mt-3">
                <p className="text-[11px] text-muted-foreground mb-1">In the rack ({ru}U)</p>
                <div className="rounded-md bg-[hsl(var(--mount))] p-1" style={{ height: ru * 26 + 8 }}><DeviceFace model={previewModel} name={device.model} heightPx={ru * 26} /></div>
              </div>
            )}

            {(createErr || job?.status === 'failed' || jobQ.isError) && (
              <p className="mt-2 text-[12px] text-destructive" role="alert" data-testid="text-artwork-error">{createErr ?? job?.error ?? (jobQ.isError ? `Status check failed: ${errMessage(jobQ.error)}` : 'The job failed.')}</p>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {createErr && <button onClick={() => generate(false)} disabled={create.isPending} className="h-9 px-3 rounded-[8px] btn-plain text-[12.5px] inline-flex items-center gap-1.5" data-testid="button-retry-request"><RotateCcw className="h-3.5 w-3.5" /> Retry request</button>}
              {jobQ.isError && <button onClick={() => jobQ.refetch()} className="h-9 px-3 rounded-[8px] btn-plain text-[12.5px] inline-flex items-center gap-1.5" data-testid="button-retry-poll"><RotateCcw className="h-3.5 w-3.5" /> Check again</button>}
              {!jobId && !createErr && (
                <button onClick={() => generate(true)} disabled={create.isPending} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50" data-testid="button-generate-artwork">
                  {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Generate drawing
                </button>
              )}
              {(job?.status === 'failed' || job?.status === 'succeeded') && !job.accepted && (
                <button onClick={() => { setJobId(null); generate(true); }} disabled={create.isPending} className="h-9 px-3 rounded-[8px] btn-plain text-[12.5px] inline-flex items-center gap-1.5" data-testid="button-regenerate-artwork"><RotateCcw className="h-3.5 w-3.5" /> {job.status === 'failed' ? 'Try again' : 'Generate another'}</button>
              )}
              {job?.status === 'succeeded' && job.artworkUrl && !job.accepted && (
                <button onClick={doAccept} disabled={accept.isPending} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50" data-testid="button-accept-artwork">
                  {accept.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Accept drawing
                </button>
              )}
            </div>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
