// Accept and sign, inline on the client's page (client portal CLP-024): the client types their name, adds their
// signature with ProTech Sign's own signature pad (drawn or typed), agrees to sign electronically, and the signature
// goes to ProTech Sign's signing endpoint for that document (consent, name, date, IP, audit chain, final PDF).
import { useRef, useState } from 'react';
import { PenLine, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { ApiError, get, post } from '@/lib/api';
import { SignatureDialog } from '@/pages/sign/components/signature-dialog';

const CONSENT = 'I agree to sign this document electronically, and I understand my electronic signature is legally binding, the same as a handwritten one.';

interface SignView { fields: Array<{ id: string; type: string }>; consentText?: string }

export function AcceptAndSign({ what, defaultName, summary, onAccept, onSigned }: {
  what: string;
  defaultName: string;
  summary: React.ReactNode;
  /** Starts the acceptance on the server and returns ProTech Sign's signing token (null when already accepted). */
  onAccept: (signerName: string) => Promise<string | null>;
  onSigned: () => Promise<void> | void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(defaultName);
  const [signature, setSignature] = useState<{ dataUrl: string; method: 'drawn' | 'typed' } | null>(null);
  const [padOpen, setPadOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const token = await onAccept(name.trim());
      if (token) {
        const view = await get<SignView>(`/api/public/sign/${token}`);
        const values: Record<string, string> = {};
        const methods: Record<string, 'drawn' | 'typed'> = {};
        for (const f of view.fields) {
          if (f.type === 'signature') { values[f.id] = signature!.dataUrl; methods[f.id] = signature!.method; } else values[f.id] = name.trim();
        }
        await post(`/api/public/sign/${token}`, { consent: true, values, methods });
      }
      await onSigned();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'This could not be signed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const ready = name.trim().length >= 2 && !!signature && consent && !busy;
  return (
    <div className="space-y-4" data-testid="panel-accept-sign">
      <div className="rounded-lg bg-muted/60 p-3 text-sm">{summary}</div>
      <FieldStack>
        <Label htmlFor="signer-name">Your full name</Label>
        <Input id="signer-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} data-testid="input-signer-name" />
      </FieldStack>
      <div className="space-y-1.5">
        <Label>Signature</Label>
        {signature ? (
          <button ref={trigger} type="button" onClick={() => setPadOpen(true)} className="flex h-24 w-full items-center justify-center rounded-lg border bg-white" aria-label="Change your signature" data-testid="button-change-signature">
            <img src={signature.dataUrl} alt="Your signature" className="max-h-20 max-w-full" />
          </button>
        ) : (
          <Button ref={trigger} type="button" variant="outline" className="h-12 w-full text-base" onClick={() => setPadOpen(true)} data-testid="button-add-signature"><PenLine /> Add your signature</Button>
        )}
      </div>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
        <Checkbox checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-0.5 size-5" data-testid="checkbox-consent" />
        <span>{CONSENT}</span>
      </label>
      {!ready && !busy && <p className="text-sm text-muted-foreground" role="status">
        Still needed · {[name.trim().length < 2 && 'Full name', !signature && 'Signature', !consent && 'Consent'].filter(Boolean).join(' · ')}
      </p>}
      {error && <p className="text-sm text-destructive" role="alert" data-testid="text-sign-error">{error}</p>}
      <Button size="action" className="w-full" disabled={!ready} onClick={() => void submit()} data-testid="button-sign-accept"><ShieldCheck /> {busy ? 'Signing…' : `Accept and sign the ${what}`}</Button>
      <p className="text-xs text-muted-foreground">Signed securely with ProTech Sign. We record your name, the date and time, and your internet address with your signature, and keep a signed copy for both of us.</p>
      <SignatureDialog open={padOpen} onOpenChange={open => {
        setPadOpen(open);
        if (!open) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
      }} kind="signature" defaultName={name} onApply={(dataUrl, method) => setSignature({ dataUrl, method })} />
    </div>
  );
}
