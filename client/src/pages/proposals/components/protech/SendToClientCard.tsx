// The proposal's "Send to client" card (client portal, CLP-010..014) on the Pricing & client tab: sends the
// presented proposal by email and/or text with Ben's message (held while switched off), or copies the link; shows
// sent, opened, views and accepted, and lets the person send it again.
import { useState } from 'react';
import { Copy, Send } from 'lucide-react';
import type { Quote } from '@shared/proposals/schemas';
import { Button } from '../ui';
import { SendStatusLine, SendToClientDialog, useSendStatus } from '@/components/client-portal/send-to-client';

export function SendToClientCard({ quote, disabled }: { quote: Quote; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const status = useSendStatus('proposals', quote.id);
  const sent = !!status.data?.document?.firstSentAt;
  const canSend = status.data?.canRelease && (quote.status === 'open' || quote.status === 'presented');
  if (!status.data?.canRelease && !status.data?.document) return null;
  return (
    <section className="card card-pad stack" aria-labelledby="os-send-h" data-testid="card-send-client">
      <h2 className="qe-h2" id="os-send-h">{canSend ? 'Send to client' : 'Client activity'}</h2>
      {canSend && <p className="small muted">Email or text a private link to the proposal. The client can choose options, sign and pay the deposit there.</p>}
      <SendStatusLine status={status.data} />
      {status.data?.link && <p className="xs muted">Client link: <code className="break-all" data-testid="text-send-link">{status.data.link}</code></p>}
      {canSend && quote.status !== 'accepted' && (
        <div className="row">
          <Button variant="primary" icon={<Send aria-hidden />} disabled={disabled} onClick={() => setOpen(true)} data-testid="button-open-send-client">{sent ? 'Send again' : 'Send to client'}</Button>
          {status.data?.link && <Button icon={<Copy aria-hidden />} onClick={() => void navigator.clipboard?.writeText(status.data!.link!)} data-testid="button-copy-send-link">Copy link</Button>}
        </div>
      )}
      {open && <SendToClientDialog kind="proposals" id={quote.id} open={open} onOpenChange={setOpen} title={`Proposal ${quote.number} v${quote.version}`} />}
    </section>
  );
}
