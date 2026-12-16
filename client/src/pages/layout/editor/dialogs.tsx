// Layout's small dialogs on the kit (they replace the standalone app's window.prompt and window.confirm).
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { formatFeet, parseFeet } from '@shared/layout/geometry';

/** The real length of the line just drawn (LAY-06): 12.5, 12'6" or 12 ft 6 in. */
export function ScaleDialog({ open, current, onSet, onCancel }: { open: boolean; current?: number; onSet: (feet: number) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setText('');
      setErr(null);
    }
  }, [open]);
  const submit = () => {
    const ft = parseFeet(text);
    if (!ft) return setErr(`Type a length in feet, like 12.5 or 12'6".`);
    onSet(ft);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Set the scale</DialogTitle>
          <DialogDescription>How long is the line you drew in real life?{current ? ' This replaces the floor’s current scale.' : ''}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="space-y-2">
          <Label htmlFor="layout-scale-length">Length in feet</Label>
          <Input id="layout-scale-length" autoFocus inputMode="decimal" value={text} onChange={(e) => { setText(e.target.value); setErr(null); }}
            placeholder={`e.g. 12'6"`} data-testid="input-scale-length" />
          {err && <p className="text-small text-danger">{err}</p>}
          {text && !err && parseFeet(text) && <p className="text-small text-ink-muted">{formatFeet(parseFeet(text)!)}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button onClick={submit} data-testid="button-set-scale">Set scale</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A destructive confirm that says what is lost. */
export function ConfirmDialog({ open, title, description, confirm, onConfirm, onCancel }: {
  open: boolean; title: string; description: ReactNode; confirm: string; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive/10 text-destructive hover:bg-destructive/15" onClick={onConfirm} data-testid="button-confirm">{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
