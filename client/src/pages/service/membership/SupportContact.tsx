import { CheckCircle2, ContactRound, Headset, Mail, MessageSquareText, Phone } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { support, supportCard } from '@shared/support-contact';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';

export type SupportState = 'paid' | 'verified' | 'sample' | 'manual';

export function SupportContact({ state }: { state: SupportState }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{support.name}</DialogTitle>
        <DialogDescription>Keep our number handy.</DialogDescription>
      </DialogHeader>
      {state !== 'manual' && (
        <LayoutRow role="status" wrap={false} className="text-control">
          {state === 'sample' ? (
            <Headset className="size-icon shrink-0 text-brand" />
          ) : (
            <CheckCircle2 className="size-icon shrink-0 text-ok" />
          )}
          <span>
            {state === 'paid'
              ? 'First payment received.'
              : state === 'verified'
                ? 'Payment method verified. We’ll bill separately when service is due.'
                : 'Test preview only. No real payment or membership.'}
          </span>
        </LayoutRow>
      )}
      <LayoutRow wrap={false} space="group" className="border-y py-4">
        <LayoutStack space="related" className="flex-1">
          <a className="text-title font-semibold tabular-nums" href={'tel:' + support.number}>
            {support.phone}
          </a>
          <a className="text-control text-brand-ink [overflow-wrap:anywhere]" href={'mailto:' + support.email}>
            {support.email}
          </a>
          <p className="text-small text-muted-foreground">
            Call, text or email any time. Priority members get a first response within 30 minutes.
          </p>
        </LayoutStack>
        <figure className="hidden shrink-0 text-center sm:block">
          <QRCodeSVG value={supportCard} size={144} marginSize={4} level="M" title="Scan to save ProTech Support" />
          <figcaption className="text-label text-muted-foreground">Scan to save on your phone</figcaption>
        </figure>
      </LayoutRow>
      <div className="grid grid-cols-3 gap-2">
        <Button asChild variant="secondary" size="sm">
          <a href={'tel:' + support.number}>
            <Phone className="max-sm:hidden" />
            Call
          </a>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <a href={'sms:' + support.number}>
            <MessageSquareText className="max-sm:hidden" />
            Text
          </a>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <a href={'mailto:' + support.email}>
            <Mail className="max-sm:hidden" />
            Email
          </a>
        </Button>
      </div>
      <LayoutStack space="tight">
        <Button asChild size="lg">
          <a href="/api/service-access/support.vcf">
            <ContactRound />
            Add to contacts
          </a>
        </Button>
        <p className="text-center text-small text-muted-foreground">Open the card, then tap Save or Add.</p>
      </LayoutStack>
    </>
  );
}
