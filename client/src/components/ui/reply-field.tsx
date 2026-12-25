import { Send } from 'lucide-react';
import { Button } from './button';
import { Input } from './input';

interface ReplyFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (value: string) => void;
  pending?: boolean;
  label: string;
  sendLabel: string;
  inputTestId?: string;
  sendTestId?: string;
}

/** The input owns the field. Keep the action within its trailing inset so a
 * longer draft still has room on narrow screens. The caller owns submission. */
export function ReplyField({
  value, onChange, onSend, pending = false, label, sendLabel, inputTestId, sendTestId,
}: ReplyFieldProps) {
  const answer = value.trim();
  const ready = !!answer && !pending;
  return (
    <form
      className="relative min-w-0"
      data-slot="reply-field"
      aria-busy={pending}
      onSubmit={event => {
        event.preventDefault();
        if (ready) onSend(answer);
      }}
    >
      <Input
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        enterKeyHint="send"
        className="pr-10"
        data-testid={inputTestId}
      />
      <Button
        type="submit"
        size="icon"
        variant={ready ? 'default' : 'ghost'}
        disabled={!ready}
        data-tap="inline"
        aria-label={sendLabel}
        className="absolute right-1 top-1/2 size-7 -translate-y-1/2 before:absolute before:-inset-1"
        data-testid={sendTestId}
      >
        <Send aria-hidden />
      </Button>
    </form>
  );
}
