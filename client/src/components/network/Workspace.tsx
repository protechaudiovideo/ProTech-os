import { ChoiceField } from '@/components/ui/choice-field';
import { useState, useMemo, useRef } from 'react';
import {
  Network,
  GitBranch,
  Cable,
  ArrowRightLeft,
  Check,
  AlertTriangle,
  Plus,
  ChevronRight,
  Server,
  Waypoints,
  CircleDot,
  RotateCcw,
  Unplug,
  Zap,
  ExternalLink,
  Trash2,
} from 'lucide-react';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { post } from '@/lib/api';
import { NETWORK_HARDWARE, calculateNetwork, hardwareFor } from '@shared/network-planner';
import { sizeRetention } from '@shared/network-retention';
import { compareNetwork } from '@shared/network-options';
import type { NetworkHardware, NetworkNode, NetworkPlan, NetworkResult, PowerMode } from '@shared/network-types';
import { path, type Snapshot } from './NetworkPlanner';
import { Power } from './Power';
import './network.css';

const title = (n: NetworkNode) => n.label || hardwareFor(n.sku)?.name || n.sku;
const name = (n: NetworkNode) => [title(n), n.room].filter(Boolean).join(' · ');
const isBranch = (n: NetworkNode) => !!hardwareFor(n.sku)?.ports?.length;
const isSupply = (n: NetworkNode) => ['adapter', 'injector'].includes(hardwareFor(n.sku)?.kind ?? '');
const watts = (w?: number | null) => (w == null ? 'Unknown' : Number(w.toFixed(2)) + ' W');
const rate = (n?: number) => (n ? (n >= 1000 ? n / 1000 + ' Gb/s' : n + ' Mb/s') : 'Check speed');
const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', signDisplay: 'exceptZero' });
const status = { fail: 'Blocked', review: 'Review', pass: 'Within limits' };
const modes: PowerMode[] = ['none', 'PoE', 'PoE+', 'PoE++', 'PoE+++', 'AC', 'passive'];
const networkViews = [
  { value: 'map', label: <><GitBranch />Design</> },
  { value: 'compare', label: <><ArrowRightLeft />Compare</> },
  { value: 'wiring', label: <><Cable />Port list</> },
  { value: 'power', label: <><Zap />Power</> },
] as const;
const example: NetworkPlan = {
  brand: 'UniFi',
  nodes: [
    { id: 'core', sku: 'USW-Pro-Max-24-PoE', room: 'Rack' },
    { id: 'edge', sku: 'USW-Flex', room: 'Garage', parent: 'core', port: 17 },
    { id: 'cam1', sku: 'UVC-G6-Turret', room: 'Driveway', parent: 'edge', trafficMbps: 10 },
    { id: 'cam2', sku: 'UVC-G6-Turret', room: 'Porch', parent: 'edge', trafficMbps: 10 },
  ],
};

type Props = { initial: Snapshot; proposalId?: string; projectId?: string; onBusy: (busy: boolean) => void };
type PlanView = {
  nodes: NetworkNode[];
  result: NetworkResult;
  select: (n: NetworkNode) => void;
  current?: NetworkNode;
};
type Edit = (changes: Partial<NetworkNode>) => void;

export default function Workspace({ initial, proposalId, projectId, onBusy }: Props) {
  const [snapshot, setSnapshot] = useState(initial);
  const [working, setWorking] = useState<NetworkPlan>();
  const [pane, setPane] = useState<(typeof networkViews)[number]['value']>(
    projectId && initial.saved ? 'wiring' : 'map',
  );
  const [active, setActive] = useState<string | undefined>(
    initial.plan.nodes.find(isBranch)?.id || initial.plan.nodes[0]?.id,
  );
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const inspect = useRef<HTMLElement>(null);
  const plan = working ?? snapshot.plan;
  const { nodes } = plan;
  const current = nodes.find((n) => n.id === active);
  const result = useMemo(() => (working ? calculateNetwork(working) : snapshot.result), [working, snapshot]);
  const select = (n: NetworkNode) => {
    setActive(n.id);
    setPane('map');
    if (window.matchMedia('(max-width: 950px)').matches)
      requestAnimationFrame(() => inspect.current?.scrollIntoView({ block: 'start' }));
  };
  const view = { nodes, result, current, select };
  const change = (next?: NetworkPlan) => {
    setNote('');
    setWorking(next);
  };
  const edit: Edit = (patch) => {
    if (!current) return;
    change({ ...plan, nodes: nodes.map((n) => (n === current ? { ...n, ...patch } : n)) });
  };
  const remove = () => {
    if (!current) return;
    change({
      ...plan,
      nodes: nodes
        .filter((n) => n !== current)
        .map((n) => ({
          ...n,
          ...(n.parent === active ? { parent: undefined, port: undefined } : {}),
          ...(n.destination === active ? { destination: undefined } : {}),
        })),
    });
    setActive(nodes.find((n) => n !== current)?.id);
  };
  const apply = async () => {
    setNote('');
    setSaving(true);
    onBusy(true);
    try {
      const saved = await post<Snapshot>(path, { proposalId, revision: snapshot.revision, plan });
      setSnapshot(saved);
      setWorking(undefined);
      setNote('Wiring saved to this draft.');
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Unable to apply the plan.');
    } finally {
      setSaving(false);
      onBusy(false);
    }
  };
  const supplies = nodes.filter((n) => isSupply(n) && !n.dark);
  const missingSupply = nodes.find((n) => {
    if (!n.injector) return false;
    const i = supplies.findIndex((s) => hardwareFor(s.sku)?.sku === n.injector);
    if (i < 0) return true;
    supplies.splice(i, 1);
    return false;
  });
  const unassigned = nodes.filter(
    (n) => !n.dark && !isSupply(n) && !isBranch(n) && !result.links.some((l) => l.id === n.id && l.port > 0),
  );
  const needsQuote = nodes.some(
    (n) =>
      !n.lineId &&
      !n.existing &&
      !n.dark &&
      n.sku !== 'LAN' &&
      !snapshot.plan.nodes.some((old) => old.id === n.id && old.sku === n.sku),
  );
  const [motion, setMotion] = useState(25);
  const [days, setDays] = useState(62);
  const cameras = nodes.filter((n) => !n.dark && /^UVC-/i.test(n.sku));
  const retention =
    cameras.length && !projectId
      ? sizeRetention(
          cameras.map((n) => ({ sku: n.sku, quantity: 1 })),
          snapshot.drives ?? [],
          { motionPercent: motion, days },
        )
      : undefined;
  const comparable = nodes.filter(isBranch);
  const comparison = comparable.find((n) => n === current) ?? comparable[0];
  const showApply = pane !== 'power' && !!proposalId && snapshot.canApply;
  return (
    <div className="np">
      <div className="np-head">
        <div className="np-logo">
          <Network size={20} />
        </div>
        <div>
          <h2>Network Planner</h2>
          <p>
            {working
              ? 'Private · Discarded on close'
              : snapshot.stale
                ? 'Equipment changed · Review wiring'
                : snapshot.saved
                  ? projectId
                    ? 'Accepted proposal · Port map'
                    : 'Saved wiring'
                  : projectId
                    ? 'No approved map · Private'
                    : proposalId
                      ? 'Saved proposal equipment'
                      : 'Private · Discarded on close'}
          </p>
        </div>
        {pane !== 'power' && nodes.length > 0 && (
          <div className={'np-badge np-' + result.status} role="status">
            {result.status === 'pass' ? <Check size={15} /> : <AlertTriangle size={15} />}
            {status[result.status]}
          </div>
        )}
      </div>
      <div className="np-toolbar">
        <Segmented
          aria-label="Network views"
          size="compact"
          options={networkViews}
          value={pane}
          onChange={setPane}
          className="max-[580px]:[&_svg]:hidden"
        />
        <div className="np-total">
          {result.switches.length} network {result.switches.length === 1 ? 'source' : 'sources'} · {result.devices}{' '}
          devices · {result.dark} dark
        </div>
        <div className="np-action">
          {working && (
            <Button
              variant="outline"
              type="button"
              disabled={saving}
              onClick={() => {
                change();
                setActive(snapshot.plan.nodes[0]?.id);
              }}
            >
              <RotateCcw size={14} />
              Reset
            </Button>
          )}
          {showApply && (
            <Button
              type="button"
              onClick={apply}
              disabled={saving || needsQuote || !!missingSupply || !nodes.length}
            >
              {saving ? 'Saving…' : 'Apply to draft'}
            </Button>
          )}
        </div>
      </div>
      {note && (
        <div className="np-note" role="status">
          {note}
        </div>
      )}
      {proposalId && (!snapshot.canApply || needsQuote) && (
        <p className="np-note">
          {!snapshot.canApply
            ? 'Read-only proposal. You can explore changes privately.'
            : 'Add new equipment to the proposal first, or mark installed equipment as existing.'}
        </p>
      )}
      {proposalId && snapshot.canApply && missingSupply && (
        <p className="np-note">
          Add {missingSupply.injector} to the proposal for {name(missingSupply)}, or include it as an existing power
          supply.
        </p>
      )}
      <fieldset className="np-content" disabled={saving}>
        {pane === 'map' ? (
          <div className={nodes.length ? 'np-layout np-populated' : 'np-layout'}>
            <section className="np-add" id="np-add">
              <Add
                {...view}
                primary={!showApply}
                add={(items) => {
                  change({ ...plan, nodes: [...nodes, ...items] });
                  select(items[0]!);
                }}
              />
              {unassigned.length > 0 && (
                <>
                  <h3>
                    <Unplug size={15} />
                    Unassigned ({unassigned.length})
                  </h3>
                  {unassigned.map((n) => (
                    <Button
                      surface="row"
                      key={n.id}
                      type="button"
                      className="np-pick"
                      aria-pressed={n === current}
                      onClick={() => select(n)}
                    >
                      {name(n)}
                      <ChevronRight size={14} />
                    </Button>
                  ))}
                </>
              )}
              {result.dark > 0 && (
                <details>
                  <summary>Dark prewire ({result.dark})</summary>
                  {nodes
                    .filter((n) => n.dark)
                    .map((n) => (
                      <Button
                        surface="row"
                        className="np-pick"
                        type="button"
                        key={n.id}
                        aria-pressed={n === current}
                        onClick={() => select(n)}
                      >
                        {name(n)}
                      </Button>
                    ))}
                </details>
              )}
              {retention && (
                <div className="np-retention">
                  <h3>Storage estimate · one UNVR</h3>
                  <div className="np-form">
                    <label className={fieldLabelClass}>
                      Recording time
                      <ChoiceField value={motion} onChange={(e) => setMotion(Number(e.target.value))}>
                        {[10, 25, 50, 75, 100].map((v) => (
                          <option key={v} value={v}>
                            {v === 100 ? 'Continuous' : v + '% motion'}
                          </option>
                        ))}
                      </ChoiceField>
                    </label>
                    <label className={fieldLabelClass}>
                      Retention
                      <ChoiceField value={days} onChange={(e) => setDays(Number(e.target.value))}>
                        {[62, 90, 120, 180, 365].map((v) => (
                          <option key={v} value={v}>
                            {v} days
                          </option>
                        ))}
                      </ChoiceField>
                    </label>
                  </div>
                  <p>Preview only. Network traffic uses peak rates.</p>
                  <p>{retention.note}</p>
                  {retention.issue && <p className="np-review">{retention.issue}</p>}
                </div>
              )}
            </section>
            <section className="np-map">
              {!nodes.length ? (
                <div className="np-empty">
                  <Waypoints size={42} />
                  <h3>Start with a switch or gateway</h3>
                  <p>Add equipment by room to check uplink speeds, PoE and spare ports.</p>
                  <Button
                    variant="outline"
                    className="whitespace-normal"
                    type="button"
                    onClick={() => {
                      change(example);
                      setActive('edge');
                    }}
                  >
                    Try a Flex with two cameras
                  </Button>
                </div>
              ) : (
                <>
                  <Button
                    variant="outline"
                    className="np-jump"
                    size="sm"
                    type="button"
                    onClick={() => document.querySelector<HTMLSelectElement>('.np-add select')?.focus()}
                  >
                    <Plus size={14} />
                    Add equipment
                  </Button>
                  <Topology {...view} />
                  <Checks {...view} />
                </>
              )}
            </section>
            <section className="np-inspect" ref={inspect}>
              {current ? (
                <Inspector
                  key={current.id}
                  {...view}
                  current={current}
                  edit={edit}
                  remove={remove}
                  compare={() => setPane('compare')}
                />
              ) : (
                <>
                  <h3>Connection details</h3>
                  <p>Select equipment to assign a port and set its power source.</p>
                </>
              )}
              <div className="np-policy">
                <h3>Design limits</h3>
                <p>10 of 16 · 18 of 24 · 38 of 48 copper ports, including uplinks.</p>
                <p>{plan.reservePercent ?? 20}% extra PoE allowance. Electrical limits are checked separately.</p>
              </div>
            </section>
          </div>
        ) : pane === 'compare' ? (
          comparison ? (
            <Compare
              {...view}
              plan={plan}
              branch={comparison}
              prices={snapshot.prices}
              setActive={setActive}
              choose={(sku) => {
                change({ ...plan, nodes: nodes.map((n) => (n === comparison ? { ...n, sku } : n)) });
                select(comparison);
              }}
            />
          ) : (
            <p className="np-note">Add a switch in Design to compare alternatives.</p>
          )
        ) : (
          pane === 'wiring' && <Wiring {...view} />
        )}
        <Power plan={plan} stale={!working && snapshot.stale} visible={pane === 'power'} />
      </fieldset>
    </div>
  );
}

function Add({ nodes, current, primary, add }: PlanView & { primary: boolean; add: (items: NetworkNode[]) => void }) {
  const [sku, setSku] = useState('');
  const [room, setRoom] = useState('');
  const [amount, setAmount] = useState('1');
  const [parent, setParent] = useState<string>();
  const [existing, setExisting] = useState(false);
  const hosts = nodes.filter(isBranch);
  const selected =
    hosts.find((n) => n === current)?.id || hosts.find((n) => n.id === current?.parent)?.id || hosts[0]?.id || '';
  const hardware = hardwareFor(sku);
  const requiresParent = !['gateway', 'injector', 'adapter'].includes(hardware?.kind ?? '');
  const target = !requiresParent
    ? ''
    : parent !== undefined && (!parent || hosts.some((n) => n.id === parent))
      ? parent
      : selected;
  const quantity = Number(amount);
  const addItems = () => {
    const items = Array.from({ length: quantity }, (_, i) => ({
      id: crypto.randomUUID(),
      sku,
      room: room.trim() || undefined,
      parent: target || undefined,
      existing: existing || undefined,
      label: quantity > 1 ? (hardware?.name ?? sku) + ' ' + (i + 1) : undefined,
    }));
    add(items);
    setAmount('1');
    setParent(undefined);
  };
  return (
    <div className="np-form">
      <h3>Add equipment</h3>
      <label className={fieldLabelClass}>
        Model
        <ChoiceField value={sku} onChange={(e) => setSku(e.target.value)}>
          <option value="">Choose a model…</option>
          {(['gateway', 'switch', 'device', 'injector', 'adapter'] as const).map((kind) => (
            <optgroup
              key={kind}
              label={
                kind === 'gateway'
                  ? 'Gateways'
                  : kind === 'switch'
                    ? 'Switches'
                    : kind === 'device'
                      ? 'Endpoints'
                      : kind === 'injector'
                        ? 'PoE injectors'
                        : 'Power adapters'
              }
            >
              {NETWORK_HARDWARE.filter((h) => h.kind === kind).map((h) => (
                <option value={h.sku} key={h.sku}>
                  {h.name} · {h.sku}
                </option>
              ))}
            </optgroup>
          ))}
        </ChoiceField>
      </label>
      <label className={fieldLabelClass}>
        Room
        <Input value={room} maxLength={100} placeholder="e.g. Garage" onChange={(e) => setRoom(e.target.value)} />
      </label>
      <div className="np-pair np-qty">
        <label className={fieldLabelClass}>
          Quantity
          <Input type="number" min={1} step={1} max={48} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="np-check">
          <Checkbox checked={existing} onCheckedChange={(v) => setExisting(v === true)} />
          Existing
        </label>
      </div>
      {hosts.length > 0 && requiresParent && (
        <label className={fieldLabelClass}>
          Connect to
          <ChoiceField value={target} onChange={(e) => setParent(e.target.value)}>
            <option value="">{hardware?.ports ? 'Upstream network' : 'Unassigned'}</option>
            {hosts.map((n) => (
              <option key={n.id} value={n.id}>
                {name(n)}
              </option>
            ))}
          </ChoiceField>
        </label>
      )}
      <Button
        type="button"
        variant={primary ? 'default' : 'outline'}
        disabled={!sku || !Number.isInteger(quantity) || quantity < 1 || quantity > 48 || nodes.length + quantity > 500}
        onClick={addItems}
      >
        <Plus size={15} />
        Add to design
      </Button>
    </div>
  );
}

function Topology({ nodes, result, current, select }: PlanView) {
  const shown = new Set<string>();
  const links = new Map(result.links.map((l) => [l.id, l]));
  const issues = new Set(result.issues.filter((i) => i.level !== 'info').map((i) => i.node));
  const build = (node: NetworkNode, depth = 0): React.ReactNode => {
    if (shown.has(node.id) || node.dark) return null;
    shown.add(node.id);
    const edge = links.get(node.id);
    const children = nodes
      .filter((n) => n.parent === node.id && !n.dark)
      .sort((a, b) => (links.get(a.id)?.port ?? 0) - (links.get(b.id)?.port ?? 0));
    const branch = result.switches.find((b) => b.id === node.id);
    const device = hardwareFor(node.sku);
    const Icon = branch ? Server : CircleDot;
    return (
      <div className="np-branch" key={node.id}>
        <Button
          surface="line"
          className="np-node"
          type="button"
          aria-pressed={current === node}
          onClick={() => select(node)}
        >
          <span className="np-node-title">
            {edge?.port ? <b className="np-port">P{edge.port}</b> : <Icon size={16} />}
            <span>
              {title(node)}
              {node.room && <small>{node.room}</small>}
            </span>
            {issues.has(node.id) && (
              <AlertTriangle size={16} className="np-warning" aria-label="Check this connection" />
            )}
            <span className="np-data">
              {edge?.feed && !['none', 'AC'].includes(edge.feed) ? edge.feed + ' · ' : ''}
              {branch
                ? edge?.uplink
                  ? 'In ' + edge.uplink
                  : 'Gateway'
                : isSupply(node)
                  ? 'Power supply'
                  : watts(edge?.watts)}
              <small>{edge ? rate(edge.speed) : branch ? 'LAN' : isSupply(node) ? 'External' : 'Unassigned'}</small>
            </span>
          </span>
          {branch && (
            <>
              <span className="np-resources">
                <span>
                  {branch.used} / {branch.capacity} copper
                </span>
                <span>
                  <Zap size={12} /> {watts(branch.watts)} of {watts(branch.budget)}
                </span>
              </span>
              {!!device?.ports && (
                <span className="np-ports" aria-hidden>
                  {device.ports.map((p) => {
                    const client = children.find((n) => links.get(n.id)?.port === p.number);
                    return (
                      <span
                        key={p.number}
                        title={
                          p.number +
                          ' · ' +
                          (client ? name(client) : edge?.uplink === p.number ? 'Uplink' : p.media + ' · ' + p.poe)
                        }
                        className={
                          edge?.uplink === p.number ? 'np-up' : client ? 'np-on' : p.media === 'fiber' ? 'np-fiber' : ''
                        }
                      >
                        {p.number}
                      </span>
                    );
                  })}
                </span>
              )}
            </>
          )}
        </Button>
        {children.length > 0 && depth < 35 && (
          <div className={depth < 3 ? 'np-down' : ''}>{children.map((n) => build(n, depth + 1))}</div>
        )}
      </div>
    );
  };
  return (
    <>
      <h3>Connection path</h3>
      {nodes.filter((n) => !n.parent).map((n) => build(n))}
      {nodes.map((n) => build(n))}
    </>
  );
}

function Checks({ nodes, result, select }: PlanView) {
  return (
    <div className="np-checks">
      <h3>Design checks</h3>
      {result.issues.length ? (
        result.issues.map((i, j) => {
          const n = nodes.find((n) => n.id === i.node);
          return (
            <Button
              surface="row"
              type="button"
              className={'np-issue np-' + i.level}
              key={j}
              onClick={() => n && select(n)}
              disabled={!n}
            >
              <span>
                {n && <b>{name(n)} · </b>}
                {i.message}
              </span>
              {n && <ChevronRight size={15} />}
            </Button>
          );
        })
      ) : (
        <p>All modeled connections are within limits.</p>
      )}
    </div>
  );
}

function portOptions(hardware: NetworkHardware, value?: number, upstream = false) {
  const ports = hardware.ports?.filter((p) => (upstream ? !hardware.ports?.some((q) => q.input) || p.input : !p.input));
  return (
    <>
      <option value="">Automatic</option>
      {value && !ports?.some((p) => p.number === value) && <option value={value}>{value} · unavailable</option>}
      {ports?.map((p) => (
        <option key={p.number} value={p.number}>
          {p.number} · {p.media === 'copper' ? '' : p.media + ' · '}
          {rate(Math.max(...p.rates))}
          {p.poe !== 'none' ? ' · ' + p.poe : ''}
        </option>
      ))}
    </>
  );
}
function Inspector({
  nodes,
  result,
  current: n,
  edit,
  remove,
  compare,
}: PlanView & { current: NetworkNode; edit: Edit; remove: () => void; compare: () => void }) {
  const hardware = hardwareFor(n.sku);
  const parent = nodes.find((p) => p.id === n.parent);
  const source = parent && hardwareFor(parent.sku);
  const branch = result.switches.find((b) => b.id === n.id);
  const link = result.links.find((l) => l.id === n.id);
  const other = nodes.filter((x) => x !== n && !x.dark && !isSupply(x));
  const remote = hardware?.ports?.some((p) => p.input);
  const devices = NETWORK_HARDWARE.filter((h) => h.kind === 'adapter' || h.kind === 'injector');
  const num = (field: 'trafficMbps' | 'requiredMbps' | 'speed' | 'cableMbps' | 'watts', label: string) => (
    <label className={fieldLabelClass}>
      {label}
      <Input
        type="number"
        min={0}
        max={1000000}
        step="any"
        value={n[field] ?? ''}
        disabled={!!n.lineId && field === 'trafficMbps' && /^UVC-/i.test(n.sku)}
        placeholder="Auto"
        onChange={(e) =>
          edit({ [field]: e.target.value === '' ? undefined : Math.max(0, Math.min(1000000, Number(e.target.value))) })
        }
      />
    </label>
  );
  return (
    <>
      <h3>{title(n)}</h3>
      <p>
        {n.sku}
        {n.room ? ' · ' + n.room : ''}
        {n.existing ? ' · Installed' : ''}
      </p>
      {hardware?.source && (
        <a className="np-source" href={hardware.source} target="_blank" rel="noreferrer">
          Specs · {hardware.verified}
          <ExternalLink size={12} />
        </a>
      )}
      {branch && (
        <div className="np-budget">
          <strong>{branch.watts === null ? 'Unknown draw' : watts(branch.budget - branch.watts) + ' remaining'}</strong>
          {branch.budget > 0 && branch.watts !== null && <progress max={branch.budget} value={branch.watts} />}
          <p>
            {branch.watts == null ? 'Awaiting power specs' : watts(branch.reserved) + ' with allowance'} ·{' '}
            {Math.max(0, branch.limit - branch.used)} more connections within the design limit
          </p>
        </div>
      )}
      {link && (
        <p className="np-traffic">
          {rate(link.speed)} link ·{' '}
          {link.trafficMbps ? link.trafficMbps + ' Mb/s modeled traffic' : 'Traffic unspecified'}
        </p>
      )}
      <label className="np-check">
        <Checkbox
          checked={!!n.locked}
          onCheckedChange={(v) =>
            edit({
              locked: v === true,
              ...(v === true && link ? { port: link.port || undefined, uplink: link.uplink } : {}),
            })
          }
        />
        Lock assignment
      </label>
      <fieldset className="np-form" disabled={n.locked}>
        {isSupply(n) && <p>Choose this model as the power source on the device it supplies.</p>}
        {!isSupply(n) && !n.dark && (
          <>
            {hardware?.kind !== 'gateway' && (
              <>
                <label className={fieldLabelClass}>
                  Parent switch
                  <ChoiceField
                    value={n.parent ?? ''}
                    onChange={(e) => edit({ parent: e.target.value || undefined, port: undefined })}
                  >
                    <option value="">{branch ? 'Upstream network' : 'Unassigned'}</option>
                    {other.filter(isBranch).map((item) => (
                      <option key={item.id} value={item.id}>
                        {name(item)}
                      </option>
                    ))}
                  </ChoiceField>
                </label>
                {source && (
                  <label className={fieldLabelClass}>
                    Parent port
                    <ChoiceField
                      value={n.port ?? ''}
                      onChange={(e) => edit({ port: Number(e.target.value) || undefined })}
                    >
                      {portOptions(source, n.port)}
                    </ChoiceField>
                  </label>
                )}
                {hardware?.kind === 'switch' && (
                  <label className={fieldLabelClass}>
                    Uplink port
                    <ChoiceField
                      value={n.uplink ?? ''}
                      onChange={(e) => edit({ uplink: Number(e.target.value) || undefined })}
                    >
                      {portOptions(hardware, n.uplink, true)}
                    </ChoiceField>
                  </label>
                )}
              </>
            )}
            {((!branch && !['none', 'AC'].includes(hardware?.feed ?? '')) || remote) && (
              <>
                <label className={fieldLabelClass}>
                  Power source
                  <ChoiceField
                    value={n.injector ?? ''}
                    onChange={(e) => edit({ injector: e.target.value || undefined, feed: undefined })}
                  >
                    <option value="">Device default</option>
                    {devices.map((d) => (
                      <option key={d.sku} value={d.sku}>
                        {d.name}
                      </option>
                    ))}
                  </ChoiceField>
                </label>
                {(remote || (!n.lineId && !hardware?.feed)) && (
                  <label className={fieldLabelClass}>
                    Power mode
                    <ChoiceField
                      value={n.feed ?? ''}
                      onChange={(e) => edit({ feed: (e.target.value || undefined) as PowerMode | undefined })}
                    >
                      <option value="">Automatic</option>
                      {modes.map((mode) => (
                        <option key={mode}>{mode}</option>
                      ))}
                    </ChoiceField>
                  </label>
                )}
                {!n.lineId && hardware?.watts == null && num('watts', 'Maximum draw (W)')}
              </>
            )}
            <details>
              <summary>Throughput and link</summary>
              <div className="np-form">
                {num('trafficMbps', 'Simultaneous traffic (Mb/s)')}
                <label className={fieldLabelClass}>
                  Destination
                  <ChoiceField
                    value={n.destination ?? ''}
                    onChange={(e) => edit({ destination: e.target.value || undefined })}
                  >
                    <option value="">Upstream</option>
                    {other.map((item) => (
                      <option key={item.id} value={item.id}>
                        {name(item)}
                      </option>
                    ))}
                  </ChoiceField>
                </label>
                {num('requiredMbps', 'Required rate (Mb/s)')}
                {num('cableMbps', 'Cable / transceiver limit (Mb/s)')}
                {!n.lineId && (!hardware || hardware.brand === 'Generic') && num('speed', 'Device rate (Mb/s)')}
              </div>
            </details>
          </>
        )}
        {!n.lineId && (
          <>
            <label className="np-check">
              <Checkbox checked={!!n.existing} onCheckedChange={(v) => edit({ existing: v === true })} />
              Existing equipment
            </label>
            <details>
              <summary>Label and room</summary>
              <div className="np-form">
                <label className={fieldLabelClass}>
                  Label
                  <Input
                    maxLength={240}
                    value={n.label ?? ''}
                    onChange={(e) => edit({ label: e.target.value || undefined })}
                  />
                </label>
                <label className={fieldLabelClass}>
                  Room
                  <Input
                    maxLength={120}
                    value={n.room ?? ''}
                    onChange={(e) => edit({ room: e.target.value || undefined })}
                  />
                </label>
              </div>
            </details>
            {n.sku === 'LAN' && (
              <label className="np-check">
                <Checkbox
                  checked={!!n.dark}
                  onCheckedChange={(v) => edit({ dark: v === true, parent: undefined, port: undefined })}
                />
                Dark prewire
              </label>
            )}
            <Button
              variant="destructive"
              type="button"
              disabled={nodes.some((d) => d.locked && (d.parent === n.id || d.destination === n.id))}
              onClick={remove}
            >
              <Trash2 size={14} />
              Remove
            </Button>
          </>
        )}
      </fieldset>
      {!!branch && (
        <Button variant="outline" type="button" className="mt-2 w-full" onClick={compare}>
          <ArrowRightLeft size={14} />
          Compare models
        </Button>
      )}
    </>
  );
}

function Compare({
  plan,
  branch,
  prices,
  choose,
  setActive,
  nodes,
  result,
}: PlanView & {
  plan: NetworkPlan;
  branch: NetworkNode;
  prices: Snapshot['prices'];
  choose: (sku: string) => void;
  setActive: (id: string) => void;
}) {
  const options = useMemo(() => compareNetwork(plan, branch.id, prices), [plan, branch, prices]);
  const target = hardwareFor(branch.sku);
  const remote = (h?: NetworkHardware) => !!h?.ports?.some((p) => p.input);
  // Compare like-for-like power options before assuming a different installation.
  const group = (sku: string) => {
    const h = hardwareFor(sku);
    return Number(remote(h) !== remote(target)) * 2 + Number(h?.brand !== target?.brand);
  };
  const choices = [{ sku: branch.sku, result, delta: 0 }, ...[...options].sort((a, b) => group(a.sku) - group(b.sku))];
  const canUse = !branch.lineId && !branch.existing && !branch.locked;
  return (
    <section className="np-list">
      <div className="np-tools">
        <label className={fieldLabelClass}>
          Compare equipment
          <ChoiceField value={branch.id} onChange={(e) => setActive(e.target.value)}>
            {nodes.filter(isBranch).map((n) => (
              <option key={n.id} value={n.id}>
                {name(n)}
              </option>
            ))}
          </ChoiceField>
        </label>
        <p>
          {canUse
            ? 'Try a model with the same connections.'
            : 'This model is fixed. Alternatives are shown for comparison only.'}{' '}
          Prices reflect the equipment difference only.
        </p>
      </div>
      <div className="np-options">
        {choices.map(({ sku, result: r, delta }, index) => {
          const hw = hardwareFor(sku);
          const sw = r.switches.find((s) => s.id === branch.id);
          const uplink = r.links.find((l) => l.id === branch.id);
          const issue =
            r.issues.find((i) => i.level === 'error') ?? r.issues.find((i) => i.level === 'review') ?? r.issues[0];
          return (
            <article key={sku}>
              <div>
                <span className={'np-badge np-' + r.status}>{status[r.status]}</span>
                <strong>{index === 0 ? 'Current' : delta === null ? 'Unpriced' : price.format(delta)}</strong>
              </div>
              <h3>
                {hw?.brand} {hw?.name}
              </h3>
              <p>{sku}</p>
              {remote(hw) && (
                <div className="np-feeds">
                  {Object.entries(hw!.budgets ?? {}).map(([mode, capacity]) => (
                    <span className={mode === uplink?.feed ? 'np-current' : ''} key={mode}>
                      {mode === 'AC' ? 'AC adapter' : mode} · {watts(capacity)}
                    </span>
                  ))}
                </div>
              )}
              {remote(target) && !remote(hw) && <p className="np-warning">Verify local AC power and mounting space.</p>}
              {sw && (
                <div className="np-facts">
                  <span>{Math.max(sw.capacity - sw.used, 0)} free copper</span>
                  <span>{sw.watts == null ? 'Unknown power' : watts(sw.budget - sw.watts) + ' free'}</span>
                  <span>{uplink ? rate(uplink.speed) + ' uplink' : 'Gateway'}</span>
                </div>
              )}
              {issue && <p>{issue.message}</p>}
              {remote(hw) && <small>Output budgets depend on the upstream feed.</small>}
              {r.issues.length > 1 && (
                <details>
                  <summary>All {r.issues.length} checks</summary>
                  {r.issues.map((i, j) => (
                    <p key={j}>{i.message}</p>
                  ))}
                </details>
              )}
              {index > 0 && canUse && (
                <Button variant="outline" type="button" onClick={() => choose(sku)}>
                  Try model
                </Button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Wiring(view: PlanView) {
  const { nodes, result, select } = view;
  return (
    <section className="np-list">
      <h3>Port assignments</h3>
      <p>
        Check the source, destination and power mode before connecting each cable. Follow the project’s work release
        status.
      </p>
      <Checks {...view} />
      {result.switches.map((sw) => {
        const host = nodes.find((n) => n.id === sw.id);
        if (!host) return null;
        const input = result.links.find((l) => l.id === host.id);
        const links = result.links.filter((l) => l.parent === host.id).sort((a, b) => a.port - b.port);
        return (
          <div key={host.id} className="np-group">
            <h3>{name(host)}</h3>
            {input && (
              <p>
                Uplink {input.uplink} to{' '}
                {input.parent
                  ? (nodes.find((n) => n.id === input.parent)?.label ?? nodes.find((n) => n.id === input.parent)?.sku) +
                    ' port ' +
                    input.port
                  : 'upstream network'}
              </p>
            )}
            {links.map((l) => {
              const child = nodes.find((n) => n.id === l.id);
              return (
                child && (
                  <Button surface="row" key={l.id} type="button" onClick={() => select(child)}>
                    <b>{l.port ? 'Port ' + l.port : 'Unassigned'}</b>
                    <span>
                      {name(child)}
                      {l.uplink ? ' · Input ' + l.uplink : ''}
                      {child.injector ? ' · ' + child.injector : ''}
                    </span>
                    <span>{rate(l.speed)}</span>
                    <span>{l.feed === 'none' ? 'Data only' : l.feed + ' · ' + watts(l.watts)}</span>
                  </Button>
                )
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
