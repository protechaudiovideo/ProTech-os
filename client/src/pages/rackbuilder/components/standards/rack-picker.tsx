import { useListProjects, type Project, type SavedRack } from '@/pages/rackbuilder/api';

export const fieldCls = 'h-9 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus:ring-2 focus:ring-ring/40';

export function useActiveProjects() {
  const q = useListProjects();
  return { ...q, projects: (q.data ?? []).filter((p) => !p.archived) };
}

export function ProjectSelect({ projects, value, onChange, testId = 'select-project' }: { projects: Project[]; value: string; onChange: (v: string) => void; testId?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={fieldCls} data-testid={testId}>
      <option value="">Choose a project</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.clientName ? ` / ${p.clientName}` : ''}</option>)}
    </select>
  );
}

/** Two-step pick of a saved rack: project, then rack. */
export function RackPicker({ projects, projectId, rackId, onProject, onRack }: {
  projects: Project[]; projectId: string; rackId: string; onProject: (v: string) => void; onRack: (r: SavedRack | null) => void;
}) {
  const racks = projects.find((p) => p.id === projectId)?.racks ?? [];
  return (
    <div className="grid sm:grid-cols-2 gap-2">
      <ProjectSelect projects={projects} value={projectId} onChange={(v) => { onProject(v); onRack(null); }} />
      <select value={rackId} disabled={!projectId} onChange={(e) => onRack(racks.find((r) => r.id === e.target.value) ?? null)} className={fieldCls} data-testid="select-rack">
        <option value="">{projectId && racks.length === 0 ? 'No saved racks' : 'Choose a rack'}</option>
        {racks.map((r) => <option key={r.id} value={r.id}>{r.current.doc.rack.name} (v{r.currentVersion}, {r.current.doc.rack.heightU}U)</option>)}
      </select>
    </div>
  );
}
