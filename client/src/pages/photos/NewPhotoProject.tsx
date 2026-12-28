import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { LocateFixed } from 'lucide-react';
import { SearchAddButton } from '@/components/ds/search-dock';
import { ClientResult, ClientResults } from '@/components/ds/client-result';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldStack } from '@/components/ui/field-stack';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ApiError, post } from '@/lib/api';
import { invalidatePhotos } from './data';

const blankSite = { address1: '', city: '', state: '', postalCode: '' };
type Site = typeof blankSite;
type LocationReply = { requestId: string } & (Site | { error: 'denied' | 'unavailable' });
const blankForm = { displayName: '', ...blankSite, phone: '', email: '' };
type Fields = typeof blankForm;
const reasons = { name: 'Name match', address: 'Address match', phone: 'Phone match', email: 'Email match', similar: 'Possible match' };
type Client = { id: string; displayName: string; address: string | null; reason: keyof typeof reasons; blocking: boolean };
type Search = { matches: Client[]; canCreate: boolean };

// Only a fresh button tap can request a fix. A manual edit, dismissal or retry
// invalidates that request so a slow response never replaces a typed address.
function useProjectLocation(requestId: string | null, apply: (site: Site) => void) {
  const [note, setNote] = useState('');
  const receive = useRef(apply);
  receive.current = apply;
  useEffect(() => {
    if (!requestId) return;
    let active = true;
    function finish(result: LocationReply) {
      if (!active || result.requestId !== requestId) return;
      active = false;
      if ('error' in result) {
        setNote(result.error === 'denied' ? 'Location access is off. Enter the address below.' : 'Couldn’t find this address. Enter it below.');
      } else {
        const { address1, city, state, postalCode } = result;
        receive.current({ address1, city, state, postalCode });
        setNote(address1 ? 'Check the street number.' : 'Enter the street address.');
      }
    }
    const unavailable = () => finish({ requestId, error: 'unavailable' });
    const timeout = window.setTimeout(unavailable, 16500);
    function nativeReply(event: Event) {
      const detail = (event as CustomEvent<LocationReply>).detail;
      if (detail?.requestId === requestId) finish(detail);
    }
    // The iPhone app resolves the address with Apple Maps. Browsers request
    // a single position only while the New project dialog is open.
    if (document.documentElement.dataset.photoLocation === '1') {
      window.addEventListener('protech:photo-location', nativeReply);
    } else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        if (!active) return;
        if (coords.accuracy > 75) return unavailable();
        void post<Site>('/api/photos/project-address', { lat: coords.latitude, lng: coords.longitude })
          .then(site => finish({ ...site, requestId }), unavailable);
      }, e => finish({ requestId, error: e.code === 1 ? 'denied' : 'unavailable' }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
    } else unavailable();
    return () => {
      active = false;
      clearTimeout(timeout);
      window.removeEventListener('protech:photo-location', nativeReply);
    };
  }, [requestId]);
  return { note: requestId ? note : '', reset: () => setNote('') };
}

export function NewPhotoProject() {
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [open, setOpen] = useState(false);
  return (
    <>
      <SearchAddButton label="New project" aria-haspopup="dialog" data-testid="button-new-photo-project"
        data-location-request={token} onClick={() => setOpen(true)} />
      {open && <ProjectDialog initialRequest={token} close={() => { setOpen(false); setToken(crypto.randomUUID()); }} />}
    </>
  );
}

function ProjectDialog({ initialRequest, close }: { initialRequest: string; close: () => void }) {
  const [, navigate] = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const qc = useQueryClient();
  const [fields, setFields] = useState(blankForm);
  const [locationId, setLocationId] = useState<string | null>(initialRequest);
  const [retryId, setRetryId] = useState(() => crypto.randomUUID());
  const [requestId] = useState(() => crypto.randomUUID());
  const location = useProjectLocation(locationId, site => setFields(f => ({ ...f, ...site })));
  const locating = !!locationId && !location.note;
  const [reviewed, setReviewed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState<{ fields: Fields; result?: Search }>();
  const result = search?.fields === fields ? search.result : undefined;
  const failed = search?.fields === fields && !result;
  const matches = result?.matches ?? [];
  const blocked = matches.some(m => m.blocking);
  const maySave = result?.canCreate && fields.displayName.trim() && fields.address1.trim() &&
    !locating && !saving && !blocked && (!matches.length || reviewed);

  useEffect(() => {
    let active = true;
    setReviewed(false);
    const timer = window.setTimeout(() => {
      void post<Search>('/api/photos/project-matches', fields).then(
        data => { if (active) setSearch({ fields, result: data }); },
        () => { if (active) setSearch({ fields }); },
      );
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [fields, attempt]);

  function recheck() {
    setSearch(undefined);
    setAttempt(n => n + 1);
  }
  function edit(key: keyof Fields, value: string) {
    if (key in blankSite) setLocationId(null);
    setProblem('');
    setFields(f => ({ ...f, [key]: value }));
  }
  function openClient(id: string) {
    void invalidatePhotos(qc);
    close();
    navigate('/photos/customer-' + id);
  }
  async function create() {
    if (!maySave || !result) return;
    setSaving(true);
    setProblem('');
    try {
      const client = await post<{ id: string }>('/api/photos/project-client', {
        ...fields, requestId, ...(matches.length && { reviewedIds: matches.map(m => m.id) }),
      });
      void qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('/api/crm') });
      openClient(client.id);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'Couldn’t confirm the new client. Check for a match before trying again.');
      setSaving(false);
      recheck();
    }
  }

  function field(key: keyof Fields, title: string, testId: string, type = 'text') {
    return (
      <FieldStack>
        <Label htmlFor={testId}>{title}</Label>
        <Input id={testId} type={type} data-testid={testId} value={fields[key]} disabled={saving}
          autoCapitalize={type === 'text' ? 'words' : 'none'} autoComplete="off"
          required={key === 'displayName' || key === 'address1'} onChange={e => edit(key, e.target.value)} />
      </FieldStack>
    );
  }

  return (
    <Dialog open onOpenChange={value => { if (!value && !saving) close(); }}>
      <DialogContent viewport="dynamic" className="scroll-py-3" data-testid="dialog-new-photo-project"
        data-location-request={locationId ?? undefined}
        onOpenAutoFocus={event => {
          if (heading.current && window.matchMedia('(max-width: 767px)').matches) {
            event.preventDefault();
            heading.current.focus();
          }
        }}>
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1}>New project</DialogTitle>
          <DialogDescription>Find a client or add one for a consultation.</DialogDescription>
        </DialogHeader>
        <form onFocusCapture={event => event.target.scrollIntoView({ block: 'nearest' })}
          onSubmit={event => { event.preventDefault(); void create(); }}>
          <LayoutStack>
            {field('displayName', 'Client name', 'input-photo-client')}
            {matches.length > 0 && (
              <LayoutStack space="tight">
                <p className="text-small text-ink-muted">{blocked ? 'Select a match to open their photos.' : 'Is this an existing client?'}</p>
                <ClientResults fit="dialog">
                  {matches.map(m => (
                    <li key={m.id}>
                      <ClientResult displayName={m.displayName} detail={[m.address, reasons[m.reason]].filter(Boolean).join(' · ')}
                        disabled={saving} data-testid={'photo-match-' + m.id} onClick={() => openClient(m.id)} />
                    </li>
                  ))}
                </ClientResults>
              </LayoutStack>
            )}
            <LayoutStack space="related">
              <LayoutRow wrap={false}>
                <span role="status" className="min-w-0 flex-1 text-small text-ink-muted">
                  {locating ? 'Finding your address…' : location.note || 'Project location'}
                </span>
                {!locating && (
                  <Button type="button" variant="link" size="inline" disabled={saving} data-testid="button-retry-photo-location"
                    data-location-request={retryId} onClick={() => {
                      location.reset();
                      setLocationId(retryId);
                      setRetryId(crypto.randomUUID());
                      setProblem('');
                    }}>
                    <LocateFixed /> Locate me
                  </Button>
                )}
              </LayoutRow>
              {field('address1', 'Street address', 'input-photo-address')}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="col-span-2">{field('city', 'City', 'input-photo-city')}</div>
                {field('state', 'State', 'input-photo-state')}
                {field('postalCode', 'ZIP', 'input-photo-zip')}
              </div>
            </LayoutStack>
            <details>
              <DisclosureSummary>Phone and email (optional)</DisclosureSummary>
              <div className="grid gap-2 sm:grid-cols-2">
                {field('phone', 'Phone', 'input-photo-phone', 'tel')}
                {field('email', 'Email', 'input-photo-email', 'email')}
              </div>
            </details>
            {failed && (
              <p role="alert" className="text-small text-danger">Couldn’t check existing clients.{' '}
                <Button variant="link" size="inline" type="button" onClick={recheck}>Retry</Button>
              </p>
            )}
            {result && !result.canCreate && <p className="text-small text-ink-muted">Select an existing client. You need Clients edit access to add one.</p>}
            {result?.canCreate && !blocked && matches.length > 0 && (
              <LayoutRow wrap={false}>
                <Checkbox id="photo-client-reviewed" checked={reviewed} disabled={saving} onCheckedChange={setReviewed} />
                <Label htmlFor="photo-client-reviewed">I checked the matches. This is a different client.</Label>
              </LayoutRow>
            )}
            {problem && <p role="alert" className="text-small text-danger">{problem}</p>}
            <DialogFooter layout="compact">
              <Button type="button" variant="outline" onClick={close} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={!maySave} data-testid="button-create-photo-project">
                {saving ? 'Creating…' : 'Create project'}
              </Button>
            </DialogFooter>
          </LayoutStack>
        </form>
      </DialogContent>
    </Dialog>
  );
}
