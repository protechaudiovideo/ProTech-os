import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, BadgeCheck, ChevronDown, ChevronUp, Copy, ShieldAlert, Trash2 } from 'lucide-react';
import { getModel } from '@/pages/rackbuilder/lib/rack/library';
import { depthWarning, rackUsage, uLabel, validatePlacement } from '@/pages/rackbuilder/lib/rack/placement';
import { CATEGORY_LABEL, RACK_TYPE_LABEL, type Category, type RackDoc } from '@/pages/rackbuilder/lib/rack/types';
import { cn } from '@/lib/utils';

interface Props {
  doc: RackDoc;
  selection: string[];
  onSelect: (id: string, additive: boolean) => void;
  onRename: (id: string, name: string) => void;
  onRenameRack: (name: string) => void;
  onMove: (id: string, uBottom: number) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

const CATS: Category[] = ['networking', 'amplification', 'control', 'power', 'accessories'];

export function DetailsPanel(p: Props) {
  const usage = rackUsage(p.doc);
  const single = p.selection.length === 1 ? p.doc.devices.find((d) => d.id === p.selection[0]) : undefined;
  return (
    <aside className="w-[292px] shrink-0 flex flex-col border-l bg-sidebar panel-in-right min-h-0" data-testid="panel-details">
      <div className="flex-1 overflow-y-auto overscroll-contain">
        <Section title="Capacity">
          <div className="flex items-end justify-between">
            <div>
              <div className="font-mono text-[22px] leading-none tnum font-medium" data-testid="text-ru-used">{usage.used}<span className="text-muted-foreground text-[13px]">/{usage.total}U</span></div>
              <div className="mt-1 text-[11px] text-muted-foreground">used</div>
            </div>
            <div className="text-right">
              <div className={cn('font-mono text-[22px] leading-none tnum font-medium', usage.free === 0 && 'text-destructive')} data-testid="text-ru-free">{usage.free}U</div>
              <div className="mt-1 text-[11px] text-muted-foreground">free</div>
            </div>
          </div>
          <div className="mt-3 flex h-2 rounded-full overflow-hidden bg-muted">
            {CATS.map((c) => usage.byCat[c] > 0 && (
              <span key={c} style={{ width: `${(usage.byCat[c] / usage.total) * 100}%`, background: `hsl(var(--cat-${c}))` }} title={`${CATEGORY_LABEL[c]}: ${usage.byCat[c]}U`} />
            ))}
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            {CATS.map((c) => (
              <div key={c} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px]" style={{ background: `hsl(var(--cat-${c}))` }} />
                <dt className="text-muted-foreground truncate">{CATEGORY_LABEL[c].split(' ')[0]}</dt>
                <dd className="ml-auto font-mono tnum">{usage.byCat[c]}U</dd>
              </div>
            ))}
          </dl>
          {(usage.watts > 0 || usage.unknownWatts > 0) && (
            <p className="mt-2 text-[11px] text-muted-foreground" data-testid="text-local-watts">
              Known nameplate load <span className="font-mono tnum text-foreground">{usage.watts}W</span>
              {usage.unknownWatts > 0 && <span> + {usage.unknownWatts} with unknown power</span>}
            </p>
          )}
        </Section>

        {single ? (
          <DeviceDetails key={single.id} {...p} id={single.id} />
        ) : p.selection.length > 1 ? (
          <Section title={`${p.selection.length} devices selected`}>
            <ul className="space-y-1 mb-3">
              {p.selection.map((id) => {
                const d = p.doc.devices.find((x) => x.id === id);
                const m = d && getModel(d.modelId);
                if (!d || !m) return null;
                return (
                  <li key={id} className="flex items-center gap-2 text-[12px]">
                    <span className="h-2 w-2 rounded-[2px]" style={{ background: `hsl(var(--cat-${m.category}))` }} />
                    <span className="truncate">{d.name}</span>
                    <span className="ml-auto font-mono text-[10.5px] text-muted-foreground tnum">{uLabel(d.uBottom, d.uBottom + m.ru - 1)}</span>
                  </li>
                );
              })}
            </ul>
            <ActionRow onDuplicate={p.onDuplicate} onDelete={p.onDelete} count={p.selection.length} />
          </Section>
        ) : (
          <RackDetails {...p} />
        )}
      </div>
    </aside>
  );
}

function RackDetails({ doc, onRenameRack, onSelect }: Props) {
  const [name, setName] = useState(doc.rack.name);
  useEffect(() => setName(doc.rack.name), [doc.rack.name]);
  usePauseCommit(name, doc.rack.name, onRenameRack);
  const sorted = [...doc.devices].sort((a, b) => b.uBottom - a.uBottom);
  return (
    <>
      <Section title="Rack">
        <Field label="Rack name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => (name.trim() ? name !== doc.rack.name && onRenameRack(name) : setName(doc.rack.name))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className={inputCls}
            data-testid="input-rack-name"
          />
        </Field>
        <dl className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
          <Stat k="Height" v={`${doc.rack.heightU}U`} />
          <Stat k="Depth" v={`${doc.rack.depthIn}"`} />
          <Stat k="Type" v={RACK_TYPE_LABEL[doc.rack.type].split(' ')[0]} />
        </dl>
      </Section>
      <Section title={`Contents · ${doc.devices.length}`}>
        {sorted.length === 0 ? (
          <p className="text-[11.5px] text-muted-foreground">No equipment placed yet.</p>
        ) : (
          <ul className="-mx-1.5">
            {sorted.map((d) => {
              const m = getModel(d.modelId);
              if (!m) return null;
              const w = depthWarning(doc, d);
              return (
                <li key={d.id}>
                  <button onClick={(e) => onSelect(d.id, e.shiftKey || e.metaKey || e.ctrlKey)} className="w-full flex items-center gap-2 rounded px-1.5 py-1 text-left text-[12px] hover:bg-muted" data-testid={`list-device-${d.id}`}>
                    <span className="w-9 font-mono text-[10.5px] text-muted-foreground tnum">U{d.uBottom + m.ru - 1}</span>
                    <span className="h-2 w-2 rounded-[2px] shrink-0" style={{ background: `hsl(var(--cat-${m.category}))` }} />
                    <span className="truncate flex-1">{d.name}</span>
                    {w && <AlertTriangle className="h-3 w-3 text-[hsl(var(--warn))]" />}
                    <span className="font-mono text-[10.5px] text-muted-foreground">{m.ru}U</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}

function DeviceDetails({ doc, id, onRename, onMove, onDelete, onDuplicate }: Props & { id: string }) {
  const d = doc.devices.find((x) => x.id === id)!;
  const m = getModel(d.modelId)!;
  const [name, setName] = useState(d.name);
  const [pos, setPos] = useState(String(d.uBottom));
  useEffect(() => setName(d.name), [d.name]);
  usePauseCommit(name, d.name, (n) => onRename(id, n));
  useEffect(() => setPos(String(d.uBottom)), [d.uBottom]);
  const posNum = Number(pos);
  const posCheck = validatePlacement(doc, m, posNum, [id]);
  const warn = depthWarning(doc, d);
  const commitPos = () => {
    if (posNum !== d.uBottom && posCheck.ok) onMove(id, posNum);
    else if (!posCheck.ok) setPos(String(d.uBottom));
  };
  const hi = d.uBottom + m.ru - 1;
  return (
    <Section title="Selected device">
      <div className="flex items-start gap-2 mb-3">
        <span className="mt-1 h-7 w-1 rounded-full" style={{ background: `hsl(var(--cat-${m.category}))` }} />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold leading-tight truncate" data-testid="text-device-name">{d.name}</div>
          <div className="text-[11.5px] text-muted-foreground truncate">{m.manufacturer} · {m.name}</div>
        </div>
      </div>
      <Field label="Friendly name">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => (name.trim() && name !== d.name ? onRename(id, name) : setName(d.name))}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className={inputCls}
          data-testid="input-device-name"
        />
      </Field>
      <Field label={`Bottom U position (occupies ${uLabel(d.uBottom, hi)})`}>
        <div className="flex gap-1">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={doc.rack.heightU - m.ru + 1}
            value={pos}
            onChange={(e) => setPos(e.target.value)}
            onBlur={commitPos}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className={cn(inputCls, 'font-mono tnum', !posCheck.ok && pos !== String(d.uBottom) && 'border-destructive focus:ring-destructive/30')}
            data-testid="input-device-u"
          />
          <StepBtn label="Move up 1U" disabled={!validatePlacement(doc, m, d.uBottom + 1, [id]).ok} onClick={() => onMove(id, d.uBottom + 1)}><ChevronUp className="h-4 w-4" /></StepBtn>
          <StepBtn label="Move down 1U" disabled={!validatePlacement(doc, m, d.uBottom - 1, [id]).ok} onClick={() => onMove(id, d.uBottom - 1)}><ChevronDown className="h-4 w-4" /></StepBtn>
        </div>
        {!posCheck.ok && pos !== String(d.uBottom) && <p className="mt-1 text-[11px] text-destructive">{posCheck.reason}</p>}
      </Field>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
        <Stat k="Height" v={`${m.ru}U`} />
        <Stat k="Depth" v={m.depthIn == null ? 'Unknown' : `${m.depthIn}"`} />
        <Stat k="Power" v={m.watts == null ? 'Unknown' : `${m.watts}W`} />
      </dl>
      {warn && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-[hsl(var(--warn)/.5)] bg-[hsl(var(--warn)/.1)] px-2 py-1.5 text-[11px]">
          <AlertTriangle className="h-3.5 w-3.5 mt-[1px] text-[hsl(var(--warn))]" /> {warn}
        </div>
      )}
      <div className="mt-2 flex items-start gap-1.5 text-[10.5px] text-muted-foreground leading-snug" data-testid="text-device-source">
        {m.source === 'db' && m.verified ? (
          <><BadgeCheck className="h-3 w-3 mt-[1px] text-[hsl(var(--ok))]" /> Verified ProTech library record{m.categoryLabel ? ` · ${m.categoryLabel}` : ''}</>
        ) : m.source === 'db' ? (
          <><ShieldAlert className="h-3 w-3 mt-[1px]" /> Unverified ProTech library record: specs may be incomplete</>
        ) : m.source === 'sample' ? (
          <><ShieldAlert className="h-3 w-3 mt-[1px] text-[hsl(var(--warn))]" /> Legacy sample item from an older draft. Not a library record, excluded from server validation, cannot be duplicated.</>
        ) : (
          <><ShieldAlert className="h-3 w-3 mt-[1px] text-destructive" /> Library ID {m.id.slice(0, 12)} was not found (archived or removed). Excluded from server validation.</>
        )}
      </div>
      <div className="mt-4">
        <ActionRow onDuplicate={onDuplicate} onDelete={onDelete} count={1} />
      </div>
    </Section>
  );
}

function ActionRow({ onDuplicate, onDelete, count }: { onDuplicate: () => void; onDelete: () => void; count: number }) {
  return (
    <div className="grid grid-cols-2 gap-1.5">
      <button onClick={onDuplicate} className="h-8 inline-flex items-center justify-center gap-1.5 rounded-md border bg-card text-[12px] font-medium hover:bg-muted" data-testid="button-panel-duplicate">
        <Copy className="h-3.5 w-3.5" /> Duplicate
      </button>
      <button onClick={onDelete} className="h-8 inline-flex items-center justify-center gap-1.5 rounded-md border border-destructive/40 text-destructive bg-card text-[12px] font-medium hover:bg-destructive hover:text-destructive-foreground" data-testid="button-panel-delete">
        <Trash2 className="h-3.5 w-3.5" /> Delete{count > 1 ? ` ${count}` : ''}
      </button>
    </div>
  );
}

const inputCls = 'w-full h-8 px-2 rounded-md border border-input bg-card text-[12.5px] outline-none focus:ring-2 focus:ring-ring/40';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="px-4 py-3.5 border-b">
      <h2 className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block mt-2 first:mt-0">
      <span className="block mb-1 text-[11px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-md bg-muted px-2 py-1.5">
      <dt className="text-muted-foreground text-[10.5px] uppercase tracking-wider">{k}</dt>
      <dd className="font-mono tnum text-[12.5px] mt-0.5">{v}</dd>
    </div>
  );
}
function StepBtn({ children, label, onClick, disabled }: { children: ReactNode; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-md border bg-card hover:bg-muted disabled:opacity-40 disabled:pointer-events-none" data-testid={`button-${label.toLowerCase().replace(/\s+/g, '-')}`}>
      {children}
    </button>
  );
}

/**
 * Name fields commit on blur/Enter, and also after a short typing pause, so a typed name is never left
 * silently uncommitted (which would keep Save disabled). Pending edits flush on unmount.
 */
function usePauseCommit(value: string, committed: string, commit: (v: string) => void, ms = 500) {
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const latest = useRef({ value, committed });
  latest.current = { value, committed };
  useEffect(() => {
    if (!value.trim() || value === committed) return;
    const t = setTimeout(() => commitRef.current(value), ms);
    return () => clearTimeout(t);
  }, [value, committed, ms]);
  useEffect(() => () => {
    const { value: v, committed: c } = latest.current;
    if (v.trim() && v !== c) commitRef.current(v);
  }, []);
}
