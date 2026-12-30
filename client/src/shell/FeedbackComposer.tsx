import { type ReactElement, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { OverlayLayersProvider } from '@/components/ui/overlay-layers';
import { useIsPhone } from '@/components/ds/use-phone';
import { useToast } from '@/hooks/use-toast';
import { post } from '@/lib/api';

// The shell sits outside module providers. Cover their floating controls while the keyboard is open.
const feedbackLayers = { overlay: 'z-300', dialog: 'z-301', fitVisualViewport: true };

export function FeedbackComposer({ app, canReview, children }: { app: string; canReview: boolean; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const phone = useIsPhone();
  const { toast } = useToast();
  const cache = useQueryClient();
  const send = useMutation({
    // Show an offline error immediately and keep the draft available for a deliberate retry.
    networkMode: 'always',
    mutationFn: () => post('/api/feedback', { message: message.trim(), app }),
    onSuccess: () => {
      setOpen(false);
      setMessage('');
      void cache.invalidateQueries({ queryKey: ['/api/admin/feedback'] });
      void cache.invalidateQueries({ queryKey: ['/api/feedback'] });
      toast({ title: 'Feedback sent', description: 'Thanks for helping improve ProTech OS.' });
    },
  });

  function changeOpen(next: boolean) {
    if (send.isPending) return;
    send.reset();
    setOpen(next);
    if (!next) setMessage('');
  }

  return (
    <OverlayLayersProvider layers={feedbackLayers}>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger asChild>{children}</DialogTrigger>
        <DialogContent inset="compact" className="max-w-md gap-3" onOpenAutoFocus={event => {
          event.preventDefault();
          (phone ? title : input).current?.focus({ preventScroll: true });
        }}>
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>Give feedback</DialogTitle>
            <DialogDescription>
              Admins see your name.
              {!send.isPending && <> <Link href={canReview ? '/admin/feedback' : '/feedback'} className="whitespace-nowrap text-brand hover:underline" onClick={() => changeOpen(false)}>{canReview ? 'View feedback' : 'My feedback'}</Link></>}
            </DialogDescription>
          </DialogHeader>
          <form className="contents" onSubmit={event => {
            event.preventDefault();
            if (message.trim() && !send.isPending) send.mutate();
          }}>
            <FieldStack>
              <Label htmlFor="staff-feedback">Feedback on {app}</Label>
              <Textarea ref={input} id="staff-feedback" data-testid="input-feedback" rows={3} maxLength={2000}
                placeholder="Suggest a feature or report a problem…"
                value={message} readOnly={send.isPending} onChange={event => setMessage(event.target.value)} />
              {message.length >= 1800 && <p className="text-small text-ink-muted" role="status">{2000 - message.length} characters left</p>}
              {send.isError && <p role="alert" className="text-small text-danger">Send failed. Please try again.</p>}
            </FieldStack>
            <DialogFooter layout="compact">
              <Button type="button" variant="outline" disabled={send.isPending} onClick={() => changeOpen(false)}>Cancel</Button>
              <Button type="submit" data-testid="button-submit-feedback" disabled={!message.trim() || send.isPending}>
                {send.isPending ? 'Sending…' : 'Submit'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </OverlayLayersProvider>
  );
}
