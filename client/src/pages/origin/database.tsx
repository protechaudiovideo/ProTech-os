import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadError } from '@/components/load-error';
import { useState, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useOriginAccess } from "./lib/access";
import { Volume2, Plus, Search, Trash2, X, Check, ChevronDown, ChevronUp } from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";

const API = "/api/origin";

async function checkWriteResponse(response: Response): Promise<void> {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(body?.error || "Unable to save changes. Please try again.");
}

interface SpeakerSpec {
  id: number;
  name: string;
  manufacturer: string;
  series: string;
  category: string;
  powerRaw: string | null;
  powerWatts: number | null;
  impedanceRaw: string | null;
  impedanceOhms: number | null;
  hasLowZ: boolean;
  hasHiZ: boolean;
  hiZTaps: { wattage: number; voltage: string }[];
  isSubwoofer: boolean;
  sensitivity: string | null;
  frequencyResponse: string | null;
  notes: string | null;
}

interface AmpSpec {
  id: number;
  model: string;
  manufacturer: string;
  series: string;
  formFactor: string | null;
  channelsRaw: string | null;
  lowZChannels: number;
  hiZChannels: number;
  dante: boolean;
  price: number | null;
  outputPower2Ohm: string | null;
  outputPower4Ohm: string | null;
  outputPower8Ohm: string | null;
  outputPowerHiZ: string | null;
  wattsPerChannel2Ohm: number | null;
  wattsPerChannel4Ohm: number | null;
  wattsPerChannel8Ohm: number | null;
  wattsPerChannelHiZ: number | null;
  btlWatts4Ohm: number | null;
  btlWatts8Ohm: number | null;
  btlWattsHiZ70V: number | null;
  btlWattsHiZ100V: number | null;
  notes: string | null;
}

type Tab = "speakers" | "amplifiers";

function useFetchJson<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) throw new Error("Failed to fetch");
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { refetch(); }, [url]);
  return { data, loading, error, refetch };
}

function BoolBadge({ value }: { value: boolean }) {
  return (
    <span
      className="inline-block px-2 py-0.5 rounded text-[10px] font-medium"
      style={{
        background: value ? "hsl(var(--o-green)/0.15)" : "hsl(var(--foreground)/0.05)",
        color: value ? "hsl(var(--o-green))" : "hsl(var(--muted-foreground)/0.7)",
      }}
    >
      {value ? "Yes" : "No"}
    </span>
  );
}

function DetailItem({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <div className="text-xs mb-0.5" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>{label}</div>
      <div style={{ color: "hsl(var(--foreground)/0.85)" }}>{value || "—"}</div>
    </div>
  );
}

function FormField({ label, value, onChange, placeholder, type = "text" }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <div>
      <label className="block text-xs mb-1" style={{ color: "hsl(var(--muted-foreground))" }}>{label}</label>
      <input
        type={type}
        value={value}
        data-testid={`input-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "")}`}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full px-3 py-2 rounded text-[12px]"
        style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)", color: "hsl(var(--foreground))", outline: "none" }}
      />
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="text-[13px]" style={{ color: "hsl(var(--muted-foreground))" }}>Loading...</div>
    </div>
  );
}

function AdminActions({ editing, deleting, saving, onEdit, onDelete, onConfirmDelete, onCancelDelete }: {
  editing: boolean;
  deleting: boolean;
  saving: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
      {deleting ? (
        <>
          <button onClick={onConfirmDelete} disabled={saving} className="p-2.5 rounded hover:bg-[hsl(var(--foreground)/0.08)]" title="Confirm delete" data-testid="button-confirm-delete">
            <Check className="w-3.5 h-3.5" style={{ color: "hsl(var(--o-red))" }} />
          </button>
          <button onClick={onCancelDelete} className="p-1 rounded hover:bg-[hsl(var(--foreground)/0.08)]" title="Cancel">
            <X className="w-3.5 h-3.5" style={{ color: "hsl(var(--muted-foreground))" }} />
          </button>
        </>
      ) : (
        <>
          {!editing ? (
            <button onClick={onEdit} className="p-2.5 rounded hover:bg-[hsl(var(--foreground)/0.08)]" title="Edit" data-testid="button-edit">
            <EditIcon className="text-primary" />
          </button>
          ) : (
            <button onClick={onDelete} className="p-2.5 rounded hover:bg-[hsl(var(--foreground)/0.08)]" title="Delete" data-testid="button-delete">
            <Trash2 className="w-3.5 h-3.5" style={{ color: "hsl(var(--muted-foreground))" }} />
          </button>
          )}
        </>
      )}
    </div>
  );
}

function CardField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>{label}</span>
      <span className="text-[12px] text-right" style={{ color: "hsl(var(--foreground)/0.85)" }}>{children}</span>
    </div>
  );
}

function SpeakersTab() {
  const queryClient = useQueryClient();
  const isAdmin = useOriginAccess().canManage;
  const { data: speakers, loading, error, refetch } = useFetchJson<SpeakerSpec[]>(`${API}/specs/speakers`);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (!speakers) return [];
    if (!search.trim()) return speakers;
    const q = search.toLowerCase();
    return speakers.filter(s =>
      s.name.toLowerCase().includes(q) ||
      s.series.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q)
    );
  }, [speakers, search]);

  const handleDelete = async (id: number) => {
    if (!isAdmin) return;
    setWriteError(null);
    setSaving(true);
    try {
      const response = await fetch(`${API}/specs/speakers/${id}`, { method: "DELETE", credentials: "same-origin" });
      await checkWriteResponse(response);
      setDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["/api/origin/speakers"] });
      await refetch();
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "Unable to delete speaker.");
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (data: Partial<SpeakerSpec>, id?: number) => {
    if (!isAdmin) return;
    setWriteError(null);
    setSaving(true);
    try {
      const url = id ? `${API}/specs/speakers/${id}` : `${API}/specs/speakers`;
      const response = await fetch(url, {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(data),
      });
      await checkWriteResponse(response);
      setEditId(null);
      setShowAddForm(false);
      await queryClient.invalidateQueries({ queryKey: ["/api/origin/speakers"] });
      await refetch();
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "Unable to save speaker.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error) return <LoadError label="speakers" retry={refetch} />;

  return (
    <div>
      <div className="flex items-center gap-2 sm:gap-3 mb-4">
        <div className="flex-1 min-w-0 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search speakers..."
            data-testid="input-search-speakers"
            className="w-full pl-10 pr-4 py-2.5 rounded text-[13px]"
            style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)", color: "hsl(var(--foreground))", outline: "none" }}
          />
        </div>
        {isAdmin && (
          <button
            onClick={() => { setShowAddForm(true); setEditId(null); }}
            data-testid="button-add"
            className="flex items-center justify-center gap-1 px-3 h-10 text-sm font-medium rounded-xl transition-colors shrink-0"
            style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))" }}
          >
            <Plus className="w-4 h-4" /> Add speaker
          </button>
        )}
      </div>

      <div className="text-[12px] mb-3" style={{ color: "hsl(var(--muted-foreground))" }} data-testid="text-count">
        {filtered.length} speaker{filtered.length !== 1 ? "s" : ""} / {filtered.filter(s => s.isSubwoofer).length} subwoofer{filtered.filter(s => s.isSubwoofer).length !== 1 ? "s" : ""}
      </div>

      {writeError && <p role="alert" className="text-red-400 text-[13px] mb-3">{writeError}</p>}

      <FormModal title="Add Speaker" open={isAdmin && showAddForm} onClose={() => setShowAddForm(false)}>
        <SpeakerForm onSave={d => handleSave(d)} onCancel={() => setShowAddForm(false)} saving={saving} />
      </FormModal>

      <div className="hidden md:block rounded-lg overflow-hidden" style={{ border: "1px solid hsl(var(--foreground)/0.08)" }}>
        <table className="w-full text-[12px]" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "hsl(var(--muted))" }}>
              <Th>Model</Th>
              <Th>Series</Th>
              <Th>Category</Th>
              <Th>Power</Th>
              <Th>Impedance</Th>
              <Th>Lo-Z</Th>
              <Th>Hi-Z</Th>
              <Th>Sub</Th>
              {isAdmin && <Th>Actions</Th>}
            </tr>
          </thead>
          <tbody>
            {filtered.map(s => (
              <SpeakerRow
                key={s.id}
                speaker={s}
                isAdmin={isAdmin}
                expanded={expandedId === s.id}
                editing={isAdmin && editId === s.id}
                deleting={isAdmin && deleteId === s.id}
                saving={saving}
                onToggleExpand={() => setExpandedId(expandedId === s.id ? null : s.id)}
                onEdit={() => { setEditId(s.id); setExpandedId(s.id); }}
                onCancelEdit={() => setEditId(null)}
                onSave={d => handleSave(d, s.id)}
                onDelete={() => setDeleteId(s.id)}
                onConfirmDelete={() => handleDelete(s.id)}
                onCancelDelete={() => setDeleteId(null)}
              />
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="text-center py-8 text-[13px]" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>
            {search.trim() ? 'No matching speakers.' : 'No speakers in the catalog yet.'}
          </div>
        )}
      </div>

      <div className="md:hidden flex flex-col gap-2">
        {filtered.map(s => (
          <SpeakerCard
            key={s.id}
            speaker={s}
            isAdmin={isAdmin}
            expanded={expandedId === s.id}
            editing={isAdmin && editId === s.id}
            deleting={isAdmin && deleteId === s.id}
            saving={saving}
            onToggleExpand={() => setExpandedId(expandedId === s.id ? null : s.id)}
            onEdit={() => { setEditId(s.id); setExpandedId(s.id); }}
            onCancelEdit={() => setEditId(null)}
            onSave={d => handleSave(d, s.id)}
            onDelete={() => setDeleteId(s.id)}
            onConfirmDelete={() => handleDelete(s.id)}
            onCancelDelete={() => setDeleteId(null)}
          />
        ))}
        {filtered.length === 0 && (
          <div className="text-center py-8 text-[13px]" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>
            {search.trim() ? 'No matching speakers.' : 'No speakers in the catalog yet.'}
          </div>
        )}
      </div>
    </div>
  );
}

function TagBadge({ label, active }: { label: string; active: boolean }) {
  return (
    <span
      className="text-[10px] px-1.5 py-0.5 rounded font-medium"
      style={{
        background: active ? "hsl(var(--o-green)/0.12)" : "hsl(var(--foreground)/0.04)",
        color: active ? "hsl(var(--o-green))" : "hsl(var(--muted-foreground)/0.45)",
      }}
    >
      {label}
    </span>
  );
}

function SpeakerCard({
  speaker: s, isAdmin, expanded, editing, deleting, saving,
  onToggleExpand, onEdit, onCancelEdit, onSave, onDelete, onConfirmDelete, onCancelDelete,
}: {
  speaker: SpeakerSpec;
  isAdmin: boolean;
  expanded: boolean;
  editing: boolean;
  deleting: boolean;
  saving: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (data: Partial<SpeakerSpec>) => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  return (
    <div className="rounded-lg" style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }} data-testid="card-item">
      <div className="px-3 py-2.5 cursor-pointer" onClick={isAdmin && !editing ? onEdit : onToggleExpand}>
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-2 min-w-0">
            {expanded ? <ChevronUp className="w-3.5 h-3.5 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />}
            <span className="font-medium text-[hsl(var(--foreground))] text-[13px] truncate">{s.name}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 ml-2">
            {s.category && <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "hsl(var(--foreground)/0.05)", color: "hsl(var(--muted-foreground))" }}>{s.category}</span>}
            {isAdmin && (
              <AdminActions editing={editing} deleting={deleting} saving={saving} onEdit={onEdit} onDelete={onDelete} onConfirmDelete={onConfirmDelete} onCancelDelete={onCancelDelete} />
            )}
          </div>
        </div>
        <div className="text-[11px] mb-2 ml-5.5" style={{ color: "hsl(var(--muted-foreground))" }}>
          {s.series}
        </div>
        <div className="flex items-center gap-3 ml-5.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <TagBadge label="Lo-Z" active={s.hasLowZ} />
            <TagBadge label="Hi-Z" active={s.hasHiZ} />
            {s.isSubwoofer && <span className="text-[10px] px-1.5 py-0.5 rounded font-medium" style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))" }}>SUB</span>}
          </div>
          <div className="ml-auto flex items-center gap-3 text-[11px]" style={{ color: "hsl(var(--muted-foreground))" }}>
            {(s.powerRaw || s.powerWatts) && <span>{s.powerRaw || `${s.powerWatts}W`}</span>}
            {(s.impedanceRaw || s.impedanceOhms) && <span>{s.impedanceRaw || `${s.impedanceOhms}Ω`}</span>}
          </div>
        </div>
      </div>
      {expanded && (
        <div style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}>
          {editing ? (
            <SpeakerForm initial={s} onSave={onSave} onCancel={onCancelEdit} saving={saving} />
          ) : (
            <div className="px-3 py-3 grid grid-cols-2 gap-3 text-[12px]" style={{ background: "hsl(var(--o-inset))" }}>
              <DetailItem label="Sensitivity" value={s.sensitivity} />
              <DetailItem label="Freq. Response" value={s.frequencyResponse} />
              <DetailItem label="Power" value={s.powerRaw || (s.powerWatts != null ? `${s.powerWatts}W` : null)} />
              <DetailItem label="Impedance" value={s.impedanceRaw || (s.impedanceOhms != null ? `${s.impedanceOhms}Ω` : null)} />
              {s.hiZTaps && s.hiZTaps.length > 0 && (
                <div className="col-span-2">
                  <DetailItem label="Hi-Z Taps" value={s.hiZTaps.map(t => `${t.wattage}W (${t.voltage})`).join(", ")} />
                </div>
              )}
              {s.notes && (
                <div className="col-span-2">
                  <DetailItem label="Notes" value={s.notes} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SpeakerRow({
  speaker: s, isAdmin, expanded, editing, deleting, saving,
  onToggleExpand, onEdit, onCancelEdit, onSave, onDelete, onConfirmDelete, onCancelDelete,
}: {
  speaker: SpeakerSpec;
  isAdmin: boolean;
  expanded: boolean;
  editing: boolean;
  deleting: boolean;
  saving: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (data: Partial<SpeakerSpec>) => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  return (
    <>
      <tr
        data-testid="row-item"
        className="transition-colors hover:bg-[hsl(var(--foreground)/0.02)] cursor-pointer"
        style={{ borderBottom: expanded ? "none" : "1px solid hsl(var(--foreground)/0.05)" }}
        onClick={isAdmin && !editing ? onEdit : onToggleExpand}
      >
        <Td>
          <div className="flex items-center gap-2">
            {expanded ? <ChevronUp className="w-3 h-3 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} /> : <ChevronDown className="w-3 h-3 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />}
            <span className="font-medium text-[hsl(var(--foreground))]">{s.name}</span>
          </div>
        </Td>
        <Td>{s.series || "—"}</Td>
        <Td>{s.category || "—"}</Td>
        <Td>{s.powerRaw || (s.powerWatts ? `${s.powerWatts}W` : "—")}</Td>
        <Td>{s.impedanceRaw || (s.impedanceOhms ? `${s.impedanceOhms}Ω` : "—")}</Td>
        <Td><BoolBadge value={s.hasLowZ} /></Td>
        <Td><BoolBadge value={s.hasHiZ} /></Td>
        <Td><BoolBadge value={s.isSubwoofer} /></Td>
        {isAdmin && (
          <Td>
            <AdminActions editing={editing} deleting={deleting} saving={saving} onEdit={onEdit} onDelete={onDelete} onConfirmDelete={onConfirmDelete} onCancelDelete={onCancelDelete} />
          </Td>
        )}
      </tr>
      {expanded && (
        <tr style={{ borderBottom: "1px solid hsl(var(--foreground)/0.05)" }}>
          <td colSpan={isAdmin ? 9 : 8} style={{ padding: 0 }}>
            {editing ? (
              <SpeakerForm initial={s} onSave={onSave} onCancel={onCancelEdit} saving={saving} />
            ) : (
              <div className="px-6 py-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-[12px]" style={{ background: "hsl(var(--o-inset))" }}>
                <DetailItem label="Sensitivity" value={s.sensitivity} />
                <DetailItem label="Frequency Response" value={s.frequencyResponse} />
                <DetailItem label="Power (parsed)" value={s.powerWatts != null ? `${s.powerWatts}W` : null} />
                <DetailItem label="Impedance (parsed)" value={s.impedanceOhms != null ? `${s.impedanceOhms}Ω` : null} />
                {s.hiZTaps && s.hiZTaps.length > 0 && (
                  <DetailItem label="Hi-Z Taps" value={s.hiZTaps.map(t => `${t.wattage}W (${t.voltage})`).join(", ")} />
                )}
                {s.notes && <DetailItem label="Notes" value={s.notes} />}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function FormModal({ title, open, onClose, children }: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden"
        onCloseAutoFocus={e => {
          e.preventDefault();
          document.querySelector<HTMLButtonElement>('[data-testid="button-add"]')?.focus({ preventScroll: true });
        }}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-1 py-1">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

function SpeakerForm({ initial, onSave, onCancel, saving }: {
  initial?: SpeakerSpec;
  onSave: (data: Partial<SpeakerSpec>) => void;
  onCancel: () => void;
  saving: boolean;
}) {
  const [name, setName] = useState(initial?.name || "");
  const [series, setSeries] = useState(initial?.series || "");
  const [category, setCategory] = useState(initial?.category || "");
  const [powerRaw, setPowerRaw] = useState(initial?.powerRaw || "");
  const [powerWatts, setPowerWatts] = useState(initial?.powerWatts?.toString() || "");
  const [impedanceRaw, setImpedanceRaw] = useState(initial?.impedanceRaw || "");
  const [impedanceOhms, setImpedanceOhms] = useState(initial?.impedanceOhms?.toString() || "");
  const [hasLowZ, setHasLowZ] = useState(initial?.hasLowZ ?? true);
  const [hasHiZ, setHasHiZ] = useState(initial?.hasHiZ ?? false);
  const [isSubwoofer, setIsSubwoofer] = useState(initial?.isSubwoofer ?? false);
  const [sensitivity, setSensitivity] = useState(initial?.sensitivity || "");
  const [frequencyResponse, setFrequencyResponse] = useState(initial?.frequencyResponse || "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [hiZTaps, setHiZTaps] = useState<{ wattage: string; voltage: string }[]>(
    initial?.hiZTaps?.length
      ? initial.hiZTaps.map(t => ({ wattage: String(t.wattage), voltage: t.voltage }))
      : []
  );

  const addTap = (voltage: "70V" | "100V") => {
    setHiZTaps([...hiZTaps, { wattage: "", voltage }]);
  };
  const updateTap = (i: number, key: "wattage" | "voltage", val: string) => {
    setHiZTaps(hiZTaps.map((t, idx) => idx === i ? { ...t, [key]: val } : t));
  };
  const removeTap = (i: number) => {
    setHiZTaps(hiZTaps.filter((_, idx) => idx !== i));
  };

  const handleSubmit = () => {
    if (!name.trim()) return;
    const cleanedTaps = hasHiZ
      ? hiZTaps
          .map(t => ({ wattage: parseFloat(t.wattage), voltage: t.voltage }))
          .filter(t => !isNaN(t.wattage) && t.wattage > 0 && t.voltage)
          .sort((a, b) => b.wattage - a.wattage)
      : [];
    onSave({
      name: name.trim(),
      series,
      category,
      powerRaw: powerRaw || null,
      powerWatts: powerWatts ? parseInt(powerWatts) : null,
      impedanceRaw: impedanceRaw || null,
      impedanceOhms: impedanceOhms ? parseFloat(impedanceOhms) : null,
      hasLowZ,
      hasHiZ,
      hiZTaps: cleanedTaps,
      isSubwoofer,
      sensitivity: sensitivity || null,
      frequencyResponse: frequencyResponse || null,
      notes: notes || null,
    });
  };

  return (
    <div className={initial ? "px-3 sm:px-4 py-4 rounded-lg mb-3" : ""} style={initial ? { background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" } : undefined}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <FormField label="Model Name *" value={name} onChange={setName} />
        <FormField label="Series" value={series} onChange={setSeries} />
        <FormField label="Category" value={category} onChange={setCategory} />
        <FormField label="Power (raw)" value={powerRaw} onChange={setPowerRaw} placeholder="e.g. 50W" />
        <FormField label="Power (watts)" value={powerWatts} onChange={setPowerWatts} type="number" />
        <FormField label="Impedance (raw)" value={impedanceRaw} onChange={setImpedanceRaw} placeholder="e.g. 8Ω" />
        <FormField label="Impedance (ohms)" value={impedanceOhms} onChange={setImpedanceOhms} type="number" />
        <FormField label="Sensitivity" value={sensitivity} onChange={setSensitivity} placeholder="e.g. 87 dB" />
        <FormField label="Frequency Response" value={frequencyResponse} onChange={setFrequencyResponse} />
        <FormField label="Notes" value={notes} onChange={setNotes} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 mb-3">
        <label className="flex items-center gap-2 min-h-10 text-[13px] cursor-pointer" style={{ color: "hsl(var(--foreground)/0.85)" }}>
          <input type="checkbox" checked={hasLowZ} onChange={e => setHasLowZ(e.target.checked)} className="size-4 accent-[hsl(var(--primary))]" />
          Lo-Z
        </label>
        <label className="flex items-center gap-2 min-h-10 text-[13px] cursor-pointer" style={{ color: "hsl(var(--foreground)/0.85)" }}>
          <input type="checkbox" checked={hasHiZ} onChange={e => setHasHiZ(e.target.checked)} className="size-4 accent-[hsl(var(--primary))]" />
          Hi-Z
        </label>
        <label className="flex items-center gap-2 min-h-10 text-[13px] cursor-pointer" style={{ color: "hsl(var(--foreground)/0.85)" }}>
          <input type="checkbox" checked={isSubwoofer} onChange={e => setIsSubwoofer(e.target.checked)} className="size-4 accent-[hsl(var(--primary))]" />
          Subwoofer
        </label>
      </div>
      {hasHiZ && (
        <div className="mb-3 p-3 rounded" style={{ background: "hsl(var(--o-inset))", border: "1px solid hsl(var(--foreground)/0.06)" }}>
          <div className="flex items-center justify-between mb-2">
            <div className="text-[12px] font-medium" style={{ color: "hsl(var(--foreground)/0.85)" }}>Hi-Z Transformer Taps</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => addTap("70V")}
                className="px-2 py-1 rounded text-[11px]"
                style={{ background: "hsl(var(--o-field))", color: "hsl(var(--foreground)/0.85)", border: "1px solid hsl(var(--foreground)/0.1)" }}
              >
                + 70V tap
              </button>
              <button
                type="button"
                onClick={() => addTap("100V")}
                className="px-2 py-1 rounded text-[11px]"
                style={{ background: "hsl(var(--o-field))", color: "hsl(var(--foreground)/0.85)", border: "1px solid hsl(var(--foreground)/0.1)" }}
              >
                + 100V tap
              </button>
            </div>
          </div>
          {hiZTaps.length === 0 ? (
            <div className="text-[11px]" style={{ color: "hsl(var(--muted-foreground))" }}>No taps yet — add at least one for this Hi-Z speaker to be usable in projects.</div>
          ) : (
            <div className="flex flex-col gap-2">
              {hiZTaps.map((t, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="number"
                    step="0.1"
                    value={t.wattage}
                    onChange={e => updateTap(i, "wattage", e.target.value)}
                    placeholder="Watts"
                    className="px-2 py-1 rounded text-[12px]"
                    style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)", color: "hsl(var(--foreground))", outline: "none", width: 100 }}
                  />
                  <span className="text-[11px]" style={{ color: "hsl(var(--muted-foreground))" }}>W @</span>
                  <select
                    value={t.voltage}
                    onChange={e => updateTap(i, "voltage", e.target.value)}
                    className="px-2 py-1 rounded text-[12px]"
                    style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)", color: "hsl(var(--foreground))", outline: "none" }}
                  >
                    <option value="70V">70V</option>
                    <option value="100V">100V</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeTap(i)}
                    className="ml-auto p-1 rounded"
                    style={{ color: "hsl(var(--o-red)/0.7)" }}
                    aria-label="Remove tap"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          onClick={handleSubmit}
          disabled={saving || !name.trim()}
          data-testid="button-submit"
          className="px-4 py-2 rounded text-[12px] font-medium"
          style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))", opacity: saving || !name.trim() ? 0.5 : 1 }}
        >
          {saving ? "Saving..." : initial ? "Update" : "Add Speaker"}
        </button>
        <button onClick={onCancel} className="px-4 py-2 rounded text-[12px]" style={{ color: "hsl(var(--muted-foreground))" }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function AmplifiersTab() {
  const isAdmin = useOriginAccess().canManage;
  const { data: amps, loading, error, refetch } = useFetchJson<AmpSpec[]>(`${API}/specs/amplifiers`);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (!amps) return [];
    if (!search.trim()) return amps;
    const q = search.toLowerCase();
    return amps.filter(a =>
      a.model.toLowerCase().includes(q) ||
      a.series.toLowerCase().includes(q) ||
      (a.formFactor || "").toLowerCase().includes(q)
    );
  }, [amps, search]);

  const handleDelete = async (id: number) => {
    if (!isAdmin) return;
    setWriteError(null);
    setSaving(true);
    try {
      const response = await fetch(`${API}/specs/amplifiers/${id}`, { method: "DELETE", credentials: "same-origin" });
      await checkWriteResponse(response);
      setDeleteId(null);
      await refetch();
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "Unable to delete amplifier.");
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (data: Partial<AmpSpec>, id?: number) => {
    if (!isAdmin) return;
    setWriteError(null);
    setSaving(true);
    try {
      const url = id ? `${API}/specs/amplifiers/${id}` : `${API}/specs/amplifiers`;
      const response = await fetch(url, {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(data),
      });
      await checkWriteResponse(response);
      setEditId(null);
      setShowAddForm(false);
      await refetch();
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "Unable to save amplifier.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error) return <LoadError label="amplifiers" retry={refetch} />;

  return (
    <div>
      <div className="flex items-center gap-2 sm:gap-3 mb-4">
        <div className="flex-1 min-w-0 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search amplifiers..."
            data-testid="input-search-amplifiers"
            className="w-full pl-10 pr-4 py-2.5 rounded text-[13px]"
            style={{ background: "hsl(var(--o-field))", border: "1px solid hsl(var(--foreground)/0.1)", color: "hsl(var(--foreground))", outline: "none" }}
          />
        </div>
        {isAdmin && (
          <button
            onClick={() => { setShowAddForm(true); setEditId(null); }}
            data-testid="button-add"
            className="flex items-center justify-center gap-1 px-3 h-10 text-sm font-medium rounded-xl transition-colors shrink-0"
            style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))" }}
          >
            <Plus className="w-4 h-4" /> Add amplifier
          </button>
        )}
      </div>

      <div className="text-[12px] mb-3" style={{ color: "hsl(var(--muted-foreground))" }} data-testid="text-count">
        {filtered.length} amplifier{filtered.length !== 1 ? "s" : ""} / {filtered.filter(a => a.dante).length} Dante-enabled
      </div>

      {writeError && <p role="alert" className="text-red-400 text-[13px] mb-3">{writeError}</p>}

      <FormModal title="Add Amplifier" open={isAdmin && showAddForm} onClose={() => setShowAddForm(false)}>
        <AmpForm onSave={d => handleSave(d)} onCancel={() => setShowAddForm(false)} saving={saving} />
      </FormModal>

      <div className="hidden md:block rounded-lg overflow-hidden" style={{ border: "1px solid hsl(var(--foreground)/0.08)" }}>
        <table className="w-full text-[12px]" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "hsl(var(--muted))" }}>
              <Th>Model</Th>
              <Th>Series</Th>
              <Th>Form Factor</Th>
              <Th>Channels</Th>
              <Th>Dante</Th>
              <Th>Price</Th>
              <Th>8Ω/ch</Th>
              <Th>4Ω/ch</Th>
              {isAdmin && <Th>Actions</Th>}
            </tr>
          </thead>
          <tbody>
            {filtered.map(a => (
              <AmpRow
                key={a.id}
                amp={a}
                isAdmin={isAdmin}
                expanded={expandedId === a.id}
                editing={isAdmin && editId === a.id}
                deleting={isAdmin && deleteId === a.id}
                saving={saving}
                onToggleExpand={() => setExpandedId(expandedId === a.id ? null : a.id)}
                onEdit={() => { setEditId(a.id); setExpandedId(a.id); }}
                onCancelEdit={() => setEditId(null)}
                onSave={d => handleSave(d, a.id)}
                onDelete={() => setDeleteId(a.id)}
                onConfirmDelete={() => handleDelete(a.id)}
                onCancelDelete={() => setDeleteId(null)}
              />
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="text-center py-8 text-[13px]" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>
            {search.trim() ? 'No matching amplifiers.' : 'No amplifiers in the catalog yet.'}
          </div>
        )}
      </div>

      <div className="md:hidden flex flex-col gap-2">
        {filtered.map(a => (
          <AmpCard
            key={a.id}
            amp={a}
            isAdmin={isAdmin}
            expanded={expandedId === a.id}
            editing={isAdmin && editId === a.id}
            deleting={isAdmin && deleteId === a.id}
            saving={saving}
            onToggleExpand={() => setExpandedId(expandedId === a.id ? null : a.id)}
            onEdit={() => { setEditId(a.id); setExpandedId(a.id); }}
            onCancelEdit={() => setEditId(null)}
            onSave={d => handleSave(d, a.id)}
            onDelete={() => setDeleteId(a.id)}
            onConfirmDelete={() => handleDelete(a.id)}
            onCancelDelete={() => setDeleteId(null)}
          />
        ))}
        {filtered.length === 0 && (
          <div className="text-center py-8 text-[13px]" style={{ color: "hsl(var(--muted-foreground)/0.85)" }}>
            {search.trim() ? 'No matching amplifiers.' : 'No amplifiers in the catalog yet.'}
          </div>
        )}
      </div>
    </div>
  );
}

function AmpCard({
  amp: a, isAdmin, expanded, editing, deleting, saving,
  onToggleExpand, onEdit, onCancelEdit, onSave, onDelete, onConfirmDelete, onCancelDelete,
}: {
  amp: AmpSpec;
  isAdmin: boolean;
  expanded: boolean;
  editing: boolean;
  deleting: boolean;
  saving: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (data: Partial<AmpSpec>) => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  return (
    <div className="rounded-lg" style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }} data-testid="card-item">
      <div className="px-3 py-2.5 cursor-pointer" onClick={isAdmin && !editing ? onEdit : onToggleExpand}>
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-2 min-w-0">
            {expanded ? <ChevronUp className="w-3.5 h-3.5 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />}
            <span className="font-medium text-[hsl(var(--foreground))] text-[13px] truncate">{a.model}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 ml-2">
            {a.price != null && <span className="text-[11px] font-medium" style={{ color: "hsl(var(--o-green))" }}>${a.price.toLocaleString()}</span>}
            {isAdmin && (
              <AdminActions editing={editing} deleting={deleting} saving={saving} onEdit={onEdit} onDelete={onDelete} onConfirmDelete={onConfirmDelete} onCancelDelete={onCancelDelete} />
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11px] mb-2 ml-5.5" style={{ color: "hsl(var(--muted-foreground))" }}>
          <span>{a.series}</span>
          {a.formFactor && <><span style={{ color: "hsl(var(--muted-foreground)/0.45)" }}>·</span><span>{a.formFactor}</span></>}
          <span style={{ color: "hsl(var(--muted-foreground)/0.45)" }}>·</span>
          <span>{a.channelsRaw || `${a.lowZChannels} Lo-Z / ${a.hiZChannels} Hi-Z`}</span>
        </div>
        <div className="flex items-center gap-3 ml-5.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {a.dante && <span className="text-[10px] px-1.5 py-0.5 rounded font-medium" style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))" }}>DANTE</span>}
          </div>
          <div className="ml-auto flex items-center gap-3 text-[11px]" style={{ color: "hsl(var(--muted-foreground))" }}>
            {a.wattsPerChannel8Ohm != null && <span>{a.wattsPerChannel8Ohm}W @ 8Ω</span>}
            {a.wattsPerChannel4Ohm != null && <span>{a.wattsPerChannel4Ohm}W @ 4Ω</span>}
          </div>
        </div>
      </div>
      {expanded && (
        <div style={{ borderTop: "1px solid hsl(var(--foreground)/0.06)" }}>
          {editing ? (
            <AmpForm initial={a} onSave={onSave} onCancel={onCancelEdit} saving={saving} />
          ) : (
            <div className="px-3 py-3 grid grid-cols-2 gap-3 text-[12px]" style={{ background: "hsl(var(--o-inset))" }}>
              <DetailItem label="Lo-Z Channels" value={String(a.lowZChannels)} />
              <DetailItem label="Hi-Z Channels" value={String(a.hiZChannels)} />
              <DetailItem label="2Ω per ch" value={a.outputPower2Ohm} />
              <DetailItem label="4Ω per ch" value={a.outputPower4Ohm} />
              <DetailItem label="8Ω per ch" value={a.outputPower8Ohm} />
              <DetailItem label="Hi-Z (70V)" value={a.outputPowerHiZ} />
              <DetailItem label="BTL 4Ω" value={a.btlWatts4Ohm != null ? `${a.btlWatts4Ohm}W` : null} />
              <DetailItem label="BTL 8Ω" value={a.btlWatts8Ohm != null ? `${a.btlWatts8Ohm}W` : null} />
              <DetailItem label="BTL Hi-Z 70V" value={a.btlWattsHiZ70V != null ? `${a.btlWattsHiZ70V}W` : null} />
              <DetailItem label="BTL Hi-Z 100V" value={a.btlWattsHiZ100V != null ? `${a.btlWattsHiZ100V}W` : null} />
              {a.notes && (
                <div className="col-span-2">
                  <DetailItem label="Notes" value={a.notes} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AmpRow({
  amp: a, isAdmin, expanded, editing, deleting, saving,
  onToggleExpand, onEdit, onCancelEdit, onSave, onDelete, onConfirmDelete, onCancelDelete,
}: {
  amp: AmpSpec;
  isAdmin: boolean;
  expanded: boolean;
  editing: boolean;
  deleting: boolean;
  saving: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (data: Partial<AmpSpec>) => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  return (
    <>
      <tr
        data-testid="row-item"
        className="transition-colors hover:bg-[hsl(var(--foreground)/0.02)] cursor-pointer"
        style={{ borderBottom: expanded ? "none" : "1px solid hsl(var(--foreground)/0.05)" }}
        onClick={isAdmin && !editing ? onEdit : onToggleExpand}
      >
        <Td>
          <div className="flex items-center gap-2">
            {expanded ? <ChevronUp className="w-3 h-3 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} /> : <ChevronDown className="w-3 h-3 shrink-0" style={{ color: "hsl(var(--muted-foreground)/0.85)" }} />}
            <span className="font-medium text-[hsl(var(--foreground))]">{a.model}</span>
          </div>
        </Td>
        <Td>{a.series || "—"}</Td>
        <Td>{a.formFactor || "—"}</Td>
        <Td>{a.channelsRaw || `${a.lowZChannels} Lo-Z / ${a.hiZChannels} Hi-Z`}</Td>
        <Td><BoolBadge value={a.dante} /></Td>
        <Td>{a.price != null ? `$${a.price.toLocaleString()}` : "—"}</Td>
        <Td>{a.wattsPerChannel8Ohm != null ? `${a.wattsPerChannel8Ohm}W` : "—"}</Td>
        <Td>{a.wattsPerChannel4Ohm != null ? `${a.wattsPerChannel4Ohm}W` : "—"}</Td>
        {isAdmin && (
          <Td>
            <AdminActions editing={editing} deleting={deleting} saving={saving} onEdit={onEdit} onDelete={onDelete} onConfirmDelete={onConfirmDelete} onCancelDelete={onCancelDelete} />
          </Td>
        )}
      </tr>
      {expanded && (
        <tr style={{ borderBottom: "1px solid hsl(var(--foreground)/0.05)" }}>
          <td colSpan={isAdmin ? 9 : 8} style={{ padding: 0 }}>
            {editing ? (
              <AmpForm initial={a} onSave={onSave} onCancel={onCancelEdit} saving={saving} />
            ) : (
              <div className="px-6 py-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-[12px]" style={{ background: "hsl(var(--o-inset))" }}>
                <DetailItem label="Lo-Z Channels" value={String(a.lowZChannels)} />
                <DetailItem label="Hi-Z Channels" value={String(a.hiZChannels)} />
                <DetailItem label="2Ω per ch" value={a.outputPower2Ohm} />
                <DetailItem label="4Ω per ch" value={a.outputPower4Ohm} />
                <DetailItem label="8Ω per ch" value={a.outputPower8Ohm} />
                <DetailItem label="Hi-Z (70V)" value={a.outputPowerHiZ} />
                <DetailItem label="BTL 4Ω" value={a.btlWatts4Ohm != null ? `${a.btlWatts4Ohm}W` : null} />
                <DetailItem label="BTL 8Ω" value={a.btlWatts8Ohm != null ? `${a.btlWatts8Ohm}W` : null} />
                <DetailItem label="BTL Hi-Z 70V" value={a.btlWattsHiZ70V != null ? `${a.btlWattsHiZ70V}W` : null} />
                <DetailItem label="BTL Hi-Z 100V" value={a.btlWattsHiZ100V != null ? `${a.btlWattsHiZ100V}W` : null} />
                {a.notes && <DetailItem label="Notes" value={a.notes} />}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function AmpForm({ initial, onSave, onCancel, saving }: {
  initial?: AmpSpec;
  onSave: (data: Partial<AmpSpec>) => void;
  onCancel: () => void;
  saving: boolean;
}) {
  const [model, setModel] = useState(initial?.model || "");
  const [series, setSeries] = useState(initial?.series || "");
  const [formFactor, setFormFactor] = useState(initial?.formFactor || "");
  const [channelsRaw, setChannelsRaw] = useState(initial?.channelsRaw || "");
  const [lowZChannels, setLowZChannels] = useState(initial?.lowZChannels?.toString() || "0");
  const [hiZChannels, setHiZChannels] = useState(initial?.hiZChannels?.toString() || "0");
  const [dante, setDante] = useState(initial?.dante ?? false);
  const [price, setPrice] = useState(initial?.price?.toString() || "");
  const [outputPower4Ohm, setOutputPower4Ohm] = useState(initial?.outputPower4Ohm || "");
  const [outputPower8Ohm, setOutputPower8Ohm] = useState(initial?.outputPower8Ohm || "");
  const [outputPowerHiZ, setOutputPowerHiZ] = useState(initial?.outputPowerHiZ || "");
  const [wattsPerChannel4Ohm, setWattsPerChannel4Ohm] = useState(initial?.wattsPerChannel4Ohm?.toString() || "");
  const [wattsPerChannel8Ohm, setWattsPerChannel8Ohm] = useState(initial?.wattsPerChannel8Ohm?.toString() || "");
  const [wattsPerChannelHiZ, setWattsPerChannelHiZ] = useState(initial?.wattsPerChannelHiZ?.toString() || "");
  const [notes, setNotes] = useState(initial?.notes || "");

  const handleSubmit = () => {
    if (!model.trim()) return;
    onSave({
      model: model.trim(),
      series,
      formFactor: formFactor || null,
      channelsRaw: channelsRaw || null,
      lowZChannels: parseInt(lowZChannels) || 0,
      hiZChannels: parseInt(hiZChannels) || 0,
      dante,
      price: price ? parseFloat(price) : null,
      outputPower4Ohm: outputPower4Ohm || null,
      outputPower8Ohm: outputPower8Ohm || null,
      outputPowerHiZ: outputPowerHiZ || null,
      wattsPerChannel4Ohm: wattsPerChannel4Ohm ? parseInt(wattsPerChannel4Ohm) : null,
      wattsPerChannel8Ohm: wattsPerChannel8Ohm ? parseInt(wattsPerChannel8Ohm) : null,
      wattsPerChannelHiZ: wattsPerChannelHiZ ? parseInt(wattsPerChannelHiZ) : null,
      notes: notes || null,
    });
  };

  return (
    <div className={initial ? "px-3 sm:px-4 py-4 rounded-lg mb-3" : ""} style={initial ? { background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" } : undefined}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <FormField label="Model *" value={model} onChange={setModel} />
        <FormField label="Series" value={series} onChange={setSeries} />
        <FormField label="Form Factor" value={formFactor} onChange={setFormFactor} placeholder="e.g. 1RU" />
        <FormField label="Channels (raw)" value={channelsRaw} onChange={setChannelsRaw} placeholder="e.g. 2 x Lo-Z / 1 x Hi-Z" />
        <FormField label="Lo-Z Channels" value={lowZChannels} onChange={setLowZChannels} type="number" />
        <FormField label="Hi-Z Channels" value={hiZChannels} onChange={setHiZChannels} type="number" />
        <FormField label="Price ($)" value={price} onChange={setPrice} type="number" />
        <FormField label="4Ω per ch (raw)" value={outputPower4Ohm} onChange={setOutputPower4Ohm} placeholder="e.g. 2 x 60W" />
        <FormField label="8Ω per ch (raw)" value={outputPower8Ohm} onChange={setOutputPower8Ohm} placeholder="e.g. 2 x 60W" />
        <FormField label="Hi-Z (raw)" value={outputPowerHiZ} onChange={setOutputPowerHiZ} placeholder="e.g. 1 x 125W" />
        <FormField label="4Ω W/ch" value={wattsPerChannel4Ohm} onChange={setWattsPerChannel4Ohm} type="number" />
        <FormField label="8Ω W/ch" value={wattsPerChannel8Ohm} onChange={setWattsPerChannel8Ohm} type="number" />
        <FormField label="Hi-Z W/ch" value={wattsPerChannelHiZ} onChange={setWattsPerChannelHiZ} type="number" />
        <FormField label="Notes" value={notes} onChange={setNotes} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 mb-3">
        <label className="flex items-center gap-2 min-h-10 text-[13px] cursor-pointer" style={{ color: "hsl(var(--foreground)/0.85)" }}>
          <input type="checkbox" checked={dante} onChange={e => setDante(e.target.checked)} className="size-4 accent-[hsl(var(--primary))]" />
          Dante
        </label>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={handleSubmit}
          disabled={saving || !model.trim()}
          data-testid="button-submit"
          className="px-4 py-2 rounded text-[12px] font-medium"
          style={{ background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))", opacity: saving || !model.trim() ? 0.5 : 1 }}
        >
          {saving ? "Saving..." : initial ? "Update" : "Add Amplifier"}
        </button>
        <button onClick={onCancel} className="px-4 py-2 rounded text-[12px]" style={{ color: "hsl(var(--muted-foreground))" }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="text-left px-3 py-2.5 text-xs font-semibold" style={{ color: "hsl(var(--muted-foreground))" }}>
      {children}
    </th>
  );
}

function Td({ children }: { children: React.ReactNode }) {
  return (
    <td className="px-3 py-2.5" style={{ color: "hsl(var(--foreground)/0.85)" }}>
      {children}
    </td>
  );
}

export default function DatabasePage() {
  const [tab, setTab] = useState<Tab>("speakers");

  return (
    <div className="max-w-[1400px] mx-auto">
      <div className="mb-4 sm:mb-6">
        <h2 className="font-heading text-lg font-semibold mb-1" data-testid="text-origin-section">Speaker and amplifier database</h2>
        <p className="text-[12px] sm:text-[13px]" style={{ color: "hsl(var(--muted-foreground))" }}>
          Browse and manage the complete product database.
        </p>
      </div>

      <div className="flex items-center gap-1 mb-4 sm:mb-6 p-1 rounded-lg w-full sm:w-auto" style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }}>
        <button
          onClick={() => setTab("speakers")}
          data-testid="tab-speakers"
          className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded text-[13px] font-medium transition-colors"
          style={{
            background: tab === "speakers" ? "hsl(var(--primary))" : "transparent",
            color: tab === "speakers" ? "hsl(var(--primary-foreground))" : "hsl(var(--muted-foreground))",
          }}
        >
          <Volume2 className="w-4 h-4" />
          Speakers
        </button>
        <button
          onClick={() => setTab("amplifiers")}
          data-testid="tab-amplifiers"
          className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded text-[13px] font-medium transition-colors"
          style={{
            background: tab === "amplifiers" ? "hsl(var(--primary))" : "transparent",
            color: tab === "amplifiers" ? "hsl(var(--primary-foreground))" : "hsl(var(--muted-foreground))",
          }}
        >
          <Volume2 className="w-4 h-4" />
          Amplifiers
        </button>
      </div>

      {tab === "speakers" ? <SpeakersTab /> : <AmplifiersTab />}
    </div>
  );
}
