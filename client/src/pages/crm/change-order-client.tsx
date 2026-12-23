// A change order on the job page, toward the client (client portal, CLP-050..058): "Send to client" (Ben may send a
// draft or waiting one, which approves it; project managers send approved ones), and what the client did with it.
import { useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SendStatusLine, SendToClientDialog, useSendStatus } from '@/components/client-portal/send-to-client';

type Props = {
  coId: string; seq: number; status: string; hasLines: boolean; canSend: boolean; canApprove: boolean;
  refresh:()=>Promise<void>;
  field?: { signed: boolean; declined: boolean; onExtend?: () => void };
};

export function ChangeOrderClientRow({ coId, seq, status, hasLines, canSend, canApprove, field, refresh }: Props) {
  const [open, setOpen] = useState(false);
  const allowed = hasLines && status !== 'declined' && ((canApprove && ['draft', 'ready', 'approved', 'sent'].includes(status)) || (canSend && ['approved', 'sent'].includes(status)));
  const visible = canSend || canApprove;
  const s = useSendStatus('change-orders', coId, visible);
  if (!visible || (!allowed && !s.data?.document)) return null;
  const doc = s.data?.document;
  const linkReady = !!(s.data?.link || doc?.firstSentAt || doc?.signedAt);
  const signed = !!field?.signed;
  const declined = !!field && (field.declined || !!doc?.declinedAt);
  const canShare = allowed && !signed && !doc?.acceptedAt && !declined && (!field || (!!s.data && !s.isError && !doc?.signedAt));
  return (
    <div className="space-y-2 px-4" data-testid={`client-row-change-order-${seq}`}>
      <SendStatusLine status={s.data} testId={`client-status-change-order-${seq}`} />
      {field && (
        <div className="space-y-2 text-sm">
          {declined ? <p className="text-destructive">Client declined. Leave this work on hold.</p> :
            signed ? <>
              <p className="text-ok">Client approved this scope. Pause and request another signature for extra work.</p>
              {field.onExtend && <Button variant="outline" className="min-h-11" onClick={field.onExtend} data-testid={`button-extend-change-order-${seq}`}>Request additional work</Button>}
            </> : <>
              <p className="text-muted-foreground">{s.isError ? 'Unable to confirm approval. Keep work on hold.' :
                linkReady ? 'Wait for client approval before starting this work.' :
                  'Share a private link so the client can sign on their phone. Wait for approval before starting.'}</p>
              {(s.isError || linkReady) && <Button variant="outline" className="min-h-11" disabled={s.isFetching} onClick={() => void Promise.all([s.refetch(),refresh()])}><RefreshCw /> Check signature</Button>}
            </>}
        </div>
      )}
      {canShare && (
        <Button size="sm" className={field ? 'min-h-11' : 'h-10'} onClick={() => setOpen(true)} data-testid={`button-send-client-change-order-${seq}`}>
          <Send /> {s.data?.document?.firstSentAt ? 'Send to client again' : status === 'draft' || status === 'ready' ? 'Approve and send to client' : 'Send to client'}
        </Button>
      )}
      {open && canShare && <SendToClientDialog kind="change-orders" id={coId} open={open} onOpenChange={setOpen} title={`Change order ${seq}`} />}
    </div>
  );
}
