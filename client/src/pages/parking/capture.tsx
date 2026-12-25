import { FieldStack } from '@/components/ui/field-stack';
import { nativeSelectClass } from '@/components/ui/kit-styles';
import { Label } from '@/components/ui/label';
// "Parking ticket" (PKT-001..PKT-004): phone first. Take a photo of the ticket (and the back if it has one), pick the
// vehicle (the short list, or type one; the last one is remembered) and, if you like, the job you were at. The photos
// are made smaller here and sent in one request; if the signal drops they stay on the page with a Retry button, and
// a retry never stores the ticket twice (the same client id).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Camera, ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TICKET_MAX_IMAGES, type ParkingSettingsView } from '@shared/parking-tickets';
import { ParkingTabs } from './common';
import { prepareTicketPhotos, uploadTicket, UploadFailed } from './prepare';

const LAST_VEHICLE = 'parking:lastVehicle';
const OTHER = '__other__';
const field = nativeSelectClass + ' w-full';

interface PickJob { id: string; name: string; number: string | null; customerName: string | null; today: boolean }

const remembered = () => { try { return localStorage.getItem(LAST_VEHICLE); } catch { return null; } };

export function CapturePage() {
  const [, navigate] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const [files, setFiles] = useState<File[]>([]);
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);
  const { data: settings } = useQuery<ParkingSettingsView>({ queryKey: ['/api/parking-tickets/settings'] });
  const { data: jobs } = useQuery<{ jobs: PickJob[] }>({ queryKey: ['/api/parking-tickets/jobs'] });
  const [vehicleChoice, setVehicleChoice] = useState<string | null>(null);
  const [vehicleText, setVehicleText] = useState('');
  const [jobId, setJobId] = useState(params.get('jobId') ?? '');
  const [state, setState] = useState<{ busy: boolean; step: string; error: string | null; retry: boolean }>({ busy: false, step: '', error: null, retry: false });
  const clientId = useRef(crypto.randomUUID());
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);

  // The vehicle: the person's last one (this phone, else their last ticket), from the list when it is there.
  useEffect(() => {
    if (!settings || vehicleChoice !== null) return;
    const last = remembered() ?? settings.lastVehicle ?? '';
    if (last && settings.vehicles.includes(last)) setVehicleChoice(last);
    else if (last) { setVehicleChoice(settings.vehicles.length ? OTHER : ''); setVehicleText(last); }
    else setVehicleChoice(settings.vehicles.length === 1 ? settings.vehicles[0]! : settings.vehicles.length ? '' : OTHER);
  }, [settings, vehicleChoice]);
  const vehicle = (vehicleChoice === OTHER || !settings?.vehicles.length ? vehicleText : vehicleChoice ?? '').trim();

  const add = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!fs.length) return;
    clientId.current = crypto.randomUUID(); // other photos: another upload
    setFiles((cur) => [...cur, ...fs].slice(0, TICKET_MAX_IMAGES));
    setState({ busy: false, step: '', error: null, retry: false });
  };

  const send = async () => {
    setState({ busy: true, step: 'Getting the photos ready…', error: null, retry: false });
    try {
      const photos = await prepareTicketPhotos(files);
      setState((s) => ({ ...s, step: 'Uploading…' }));
      const out = await uploadTicket({ clientId: clientId.current, vehicle: vehicle || null, jobId: jobId || null }, photos);
      try { if (vehicle) localStorage.setItem(LAST_VEHICLE, vehicle); } catch { /* private mode */ }
      navigate(`/parking-tickets/${out.ticket.id}`);
    } catch (err) {
      setState({ busy: false, step: '', error: err instanceof Error ? err.message : 'Not uploaded.', retry: err instanceof UploadFailed ? err.retry : false });
    }
  };

  return (
    <div className="mx-auto max-w-xl">
      <ParkingTabs />
      <PageHeader title="Parking ticket" description="Take a photo of the ticket, then enter the details for review." />
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={add} data-testid="input-ticket-camera" />
      <input ref={library} type="file" accept="image/*" multiple className="hidden" onChange={add} data-testid="input-ticket-library" />
      <div className="space-y-4">
        <div className="space-y-3 rounded-xl bg-surface p-4 ring-1 ring-line/70">
            {files.length > 0 && (
              <div className="grid grid-cols-2 gap-2" data-testid="ticket-previews">
                {previews.map((u, i) => (
                  <div key={u} className="relative overflow-hidden rounded-lg bg-surface-sunk ring-1 ring-line">
                    <img src={u} alt={i === 0 ? 'Ticket (front)' : `Ticket photo ${i + 1}`} className="aspect-[3/4] w-full object-cover" />
                    <span className="absolute left-1 top-1 rounded bg-background/80 px-1.5 text-xs">{i === 0 ? 'Front' : i === 1 ? 'Back' : `Photo ${i + 1}`}</span>
                    <Button
                      type="button" size="icon" variant="secondary" className="absolute right-1 top-1 size-8" aria-label="Remove this photo" disabled={state.busy}
                      onClick={() => { clientId.current = crypto.randomUUID(); setFiles((cur) => cur.filter((_, j) => j !== i)); }} data-testid={`button-remove-photo-${i}`}
                    ><X /></Button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {files.length < TICKET_MAX_IMAGES && (
                <Button type="button" className="h-11" onClick={() => camera.current?.click()} disabled={state.busy} data-testid="button-ticket-camera">
                  <Camera /> {files.length ? 'Add the back' : 'Take a photo'}
                </Button>
              )}
              {files.length < TICKET_MAX_IMAGES && (
                <Button type="button" variant="outline" className="h-11" onClick={() => library.current?.click()} disabled={state.busy} data-testid="button-ticket-library">
                  <ImagePlus /> From library
                </Button>
              )}
            </div>
            {!files.length && <p className="text-sm text-muted-foreground">Add a photo to enable Save. Lay the ticket flat in good light, the whole ticket in the picture. Add the back if it has writing on it.</p>}
        </div>

        <div className="space-y-3 rounded-xl bg-surface p-4 ring-1 ring-line/70">
            <FieldStack>
              <Label htmlFor={settings?.vehicles.length ? 'ticket-vehicle-select' : 'ticket-vehicle'}>Vehicle</Label>
              {settings?.vehicles.length ? (
                <select id="ticket-vehicle-select" value={vehicleChoice ?? ''} onChange={(e) => setVehicleChoice(e.target.value)} className={field} data-testid="select-ticket-vehicle">
                  <option value="">Choose the vehicle</option>
                  {settings.vehicles.map((v) => <option key={v} value={v}>{v}</option>)}
                  <option value={OTHER}>Another vehicle…</option>
                </select>
              ) : null}
              {(!settings?.vehicles.length || vehicleChoice === OTHER) && (
                <Input id="ticket-vehicle" value={vehicleText} onChange={(e) => setVehicleText(e.target.value)} placeholder="Which van or car?" maxLength={80} aria-label={settings?.vehicles.length ? 'Another vehicle' : 'Vehicle'} data-testid="input-ticket-vehicle" />
              )}
            </FieldStack>
            <FieldStack>
              <Label htmlFor="ticket-job">Job you were at <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <select id="ticket-job" value={jobId} onChange={(e) => setJobId(e.target.value)} className={field} data-testid="select-ticket-job">
                <option value="">No job</option>
                {jobs?.jobs.map((j) => <option key={j.id} value={j.id}>{j.today ? '★ ' : ''}{j.name}{j.customerName ? ` · ${j.customerName}` : ''}</option>)}
                {jobId && !jobs?.jobs.some((j) => j.id === jobId) && <option value={jobId}>This job</option>}
              </select>
            </FieldStack>
        </div>

        {state.error && (
          <div className="rounded-xl bg-danger-soft px-4 py-3 text-sm" role="alert" data-testid="text-upload-error">
            <p className="font-medium">Not uploaded</p>
            <p>{state.error}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Ben reviews tickets that need approval. Saving a photo does not approve a payment.</p>
        <Button className="h-11 w-full" disabled={!files.length || state.busy} onClick={send} data-testid="button-save-ticket">
          {state.busy ? <><Loader2 className="animate-spin" /> {state.step}</> : state.error ? <><RotateCcw /> Try again</> : 'Save and read the ticket'}
        </Button>
      </div>
    </div>
  );
}
