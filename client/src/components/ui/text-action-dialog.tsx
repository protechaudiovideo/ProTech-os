import { useId, useRef, useState, type ReactElement } from 'react';
import { Button } from './button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from './dialog';
import { FieldStack } from './field-stack';
import { Input } from './input';
import { Label } from './label';

type Opener =
  | { children: ReactElement; open?: never; onOpenChange?: never }
  | { children?: never; open: boolean; onOpenChange: (open: boolean) => void };

type Action =
  | {
      readOnly?: false;
      initialValue?: string;
      minLength?: number;
      destructive?: boolean;
      submitLabel: string;
      onConfirm: (value: string) => void;
    }
  | { readOnly: true; initialValue: string };

type TextActionProps = Action & Opener & { title: string; label: string; description?: string };

/** A short, labelled answer. Dismissing the dialog never confirms a blank answer.
 * Menu and select actions use controlled mode to avoid nesting two triggers. */
export function TextActionDialog(props: TextActionProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const setOpen = props.onOpenChange ?? setLocalOpen;
  return (
    <Dialog open={props.open ?? localOpen} onOpenChange={setOpen}>
      {props.children && <DialogTrigger asChild>{props.children}</DialogTrigger>}
      <DialogContent className="max-w-sm" {...(!props.description && { 'aria-describedby': undefined })}>
        <DialogHeader>
          <DialogTitle className="break-words">{props.title}</DialogTitle>
          {props.description && <DialogDescription>{props.description}</DialogDescription>}
        </DialogHeader>
        <Answer action={props} close={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

// The draft belongs to the mounted contents. Cancel, Escape and outside clicks discard it.
function Answer({ action, close }: { action: TextActionProps; close: () => void }) {
  const id = useId();
  const submitted = useRef(false);
  const [value, setValue] = useState(action.initialValue ?? '');
  const valid = action.readOnly || value.trim().length >= (action.minLength ?? 0);
  return (
    <form className="grid min-w-0 gap-4" onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (!valid || submitted.current) return;
      submitted.current = true;
      close();
      if (!action.readOnly) action.onConfirm(value);
    }}>
      <FieldStack>
        <Label htmlFor={id}>{action.label}</Label>
        <Input
          id={id}
          value={value}
          autoComplete="off"
          readOnly={action.readOnly}
          onFocus={event => { if (action.initialValue) event.currentTarget.select(); }}
          onChange={event => setValue(event.target.value)}
        />
      </FieldStack>
      <DialogFooter>
        {!action.readOnly && (
          <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
        )}
        <Button type="submit" disabled={!valid} variant={!action.readOnly && action.destructive ? 'destructive' : 'default'}>
          {action.readOnly ? 'Done' : action.submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
