import { useEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { Input } from '../ui';
import { centsToInput, parseUsdToCents } from '@shared/proposals/money';
import { bpsToPercentInput, parseDecimal, parsePercentToBps } from '../../lib/quoteView';

type BaseProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'defaultValue'> & { small?: boolean };

/**
 * Text input that keeps its own draft and commits on blur or Enter (Escape reverts).
 * Used for grouping fields so rows do not jump between groups on every keystroke.
 */
export function CommitText({ value, onCommit, small, className = '', ...rest }: BaseProps & { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <Input
      {...rest}
      sizeVariant={small ? 's' : 'm'}
      className={className}
      value={draft}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          setDraft(value);
        }
      }}
    />
  );
}

function useParsedField<T>(value: T, format: (v: T) => string, parse: (s: string) => T | null, onCommit: (v: T) => void) {
  const [draft, setDraft] = useState(format(value));
  const [invalid, setInvalid] = useState(false);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) {
      setDraft(format(value));
      setInvalid(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const commit = () => {
    const parsed = parse(draft);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) onCommit(parsed);
    setDraft(format(parsed));
  };
  return {
    draft,
    invalid,
    handlers: {
      onFocus: () => (focused.current = true),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        setDraft(e.target.value);
        if (invalid) setInvalid(parse(e.target.value) === null);
      },
      onBlur: () => {
        focused.current = false;
        commit();
      },
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          setDraft(format(value));
          setInvalid(false);
        }
      },
    },
  };
}

/** USD amount input → integer cents. Commits on blur/Enter; invalid input is flagged and not committed. */
export function MoneyInput({
  cents,
  onCommit,
  allowNegative,
  max = 100_000_000,
  small,
  className = '',
  ...rest
}: BaseProps & { cents: number; onCommit: (cents: number) => void; allowNegative?: boolean; max?: number }) {
  const f = useParsedField(
    cents,
    (c) => centsToInput(c),
    (s) => {
      try {
        const v = parseUsdToCents(s, { allowNegative });
        if (v === null) return null;
        if (Math.abs(v) > max) return null;
        return v;
      } catch {
        return null;
      }
    },
    onCommit,
  );
  return (
    <div className="input-affix">
      <span className="affix" aria-hidden>
        $
      </span>
      <Input
        {...rest}
        inputMode="decimal"
        sizeVariant={small ? 's' : 'm'}
        className={`num ${className}`}
        value={f.draft}
        aria-invalid={f.invalid || undefined}
        title={f.invalid ? 'Enter a valid dollar amount' : rest.title}
        {...f.handlers}
      />
    </div>
  );
}

/** Decimal input (quantity / hours) with bounded precision and range. */
export function DecimalInput({
  value,
  onCommit,
  places,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  small,
  className = '',
  suffix,
  ...rest
}: BaseProps & { value: number; onCommit: (v: number) => void; places: number; min?: number; max?: number; suffix?: string }) {
  const f = useParsedField(
    value,
    (v) => String(v),
    (s) => {
      const n = parseDecimal(s, places);
      if (n === null || n < min || n > max) return null;
      return n;
    },
    onCommit,
  );
  const input = (
    <Input
      {...rest}
      inputMode={places === 0 ? 'numeric' : 'decimal'}
      sizeVariant={small ? 's' : 'm'}
      className={`num ${suffix ? 'has-r' : ''} ${className}`}
      value={f.draft}
      aria-invalid={f.invalid || undefined}
      title={f.invalid ? `Enter a number from ${min} to ${max} with up to ${places} decimals` : rest.title}
      {...f.handlers}
    />
  );
  if (!suffix) return input;
  return (
    <div className="input-affix">
      {input}
      <span className="affix affix-r" aria-hidden>
        {suffix}
      </span>
    </div>
  );
}

/** Percentage input (two decimals) → basis points. */
export function PercentInput({ bps, onCommit, maxBps = 10_000, small, className = '', ...rest }: BaseProps & { bps: number; onCommit: (bps: number) => void; maxBps?: number }) {
  const f = useParsedField(bps, bpsToPercentInput, (s) => parsePercentToBps(s, maxBps), onCommit);
  return (
    <div className="input-affix">
      <Input
        {...rest}
        inputMode="decimal"
        sizeVariant={small ? 's' : 'm'}
        className={`num has-r ${className}`}
        value={f.draft}
        aria-invalid={f.invalid || undefined}
        title={f.invalid ? `Enter a percentage from 0 to ${maxBps / 100} with up to two decimals` : rest.title}
        {...f.handlers}
      />
      <span className="affix affix-r" aria-hidden>
        %
      </span>
    </div>
  );
}
