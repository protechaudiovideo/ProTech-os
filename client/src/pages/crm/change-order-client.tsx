// A change order on the job page, toward the client (client portal, CLP-050..058): "Send to client" (Ben may send a
// draft or waiting one, which approves it; project managers send approved ones), and what the client did with it.
import { useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SendStatusLine, SendToClientDialog, useSendStatus } from '@/components/client-portal/send-to-client';

export function ChangeOrderClientRow({ coId, seq, status, hasLines, canSend, canApprove }: { coId: string; seq: number; status: string; hasLines: boolean; canSend: boolean; canApprove: boolean }) {
  const [open, setOpen] = useState(false);
  const allowed = hasLines && status !== 'declined' && ((canApprove && ['draft', 'ready', 'approved', 'sent'].includes(status)) || (canSend && ['approved', 'sent'].includes(status)));
  const visible = canSend || canApprove;
  const s = useSendStatus('change-orders', coId, visible);
  if (!visible || (!allowed && !s.data?.document)) return null;
  return (
    <div className="space-y-2 px-4" data-testid={`client-row-change-order-${seq}`}>
      <SendStatusLine status={s.data} testId={`client-status-change-order-${seq}`} />
      {allowed && !s.data?.document?.acceptedAt && (
        <Button size="sm" className="h-10" onClick={() => setOpen(true)} data-testid={`button-send-client-change-order-${seq}`}>
          <Send /> {s.data?.document?.firstSentAt ? 'Send to client again' : status === 'draft' || status === 'ready' ? 'Approve and send to client' : 'Send to client'}
        </Button>
      )}
      {open && <SendToClientDialog kind="change-orders" id={coId} open={open} onOpenChange={setOpen} title={`Change order ${seq}`} />}
    </div>
  );
}
