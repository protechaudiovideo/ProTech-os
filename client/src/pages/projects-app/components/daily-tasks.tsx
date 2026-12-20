import { useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, Check, ChevronDown, GripVertical, MessageSquare, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import type { Tech, Task, Step } from "@shared/projects/daily-checklist";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

interface Props {
  tech: Tech;
  crew: Tech[];
  onChange: (crew: Tech[]) => void;
  onNotes: (taskId: string, stepId?: string) => void;
  canEdit: boolean;
  onHold?: boolean;
  hideDone: boolean;
  collapsed: Set<string>;
  setCollapsed: Dispatch<SetStateAction<Set<string>>>;
  editing: boolean;
}

const icon = "grid place-items-center shrink-0 size-9 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";
const add = "inline-flex items-center justify-center gap-1 rounded-lg text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 min-h-10 px-3";

function reorder<T extends Step>(items: T[], from: string, to: string, update: (items: T[]) => void) {
  const a = items.findIndex(i => i.id === from);
  const b = items.findIndex(i => i.id === to);
  if (a >= 0 && b >= 0 && a !== b) update(arrayMove(items, a, b));
}

function SortList({ items, move, children }: {
  items: Step[];
  move: (from: string, to: string) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 260, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => { if (over) move(String(active.id), String(over.id)); }}>
      <SortableContext items={items} strategy={verticalListSortingStrategy}>{children}</SortableContext>
    </DndContext>
  );
}

interface RowProps {
  item: Task | Step;
  number?: number;
  canEdit: boolean;
  onHold?: boolean;
  editing: boolean;
  checked: boolean;
  partial?: boolean;
  onCheck: () => void;
  onNotes: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onExpand?: () => void;
  expanded?: boolean;
  children?: ReactNode;
}

function Row({ item, number, canEdit, onHold, editing, checked, partial, onCheck, onNotes, onEdit, onDelete, onExpand, expanded, children }: RowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id, disabled: !canEdit });
  const start = useRef<{ x: number; y: number } | null>(null);
  const suppress = useRef(false);
  const [revealed, reveal] = useState(false);
  const task = "steps" in item;
  const comments = item.comments.length;
  const showDelete = canEdit && revealed && !editing;

  return (
    <div ref={setNodeRef} data-testid={`daily-row-${item.id}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative min-w-0 bg-card", task && "rounded-xl border my-2",
        isDragging && "z-20 shadow-lg ring-2 ring-emerald-500")}>
      <div className="relative overflow-hidden rounded-[inherit]">
        {showDelete && (
          <button type="button" aria-label={`Delete ${item.text}`} data-testid={`daily-delete-${item.id}`}
            className="absolute right-0 inset-y-0 w-20 bg-red-600 text-white font-medium text-sm"
            onClick={() => { reveal(false); onDelete(); }}>Delete</button>
        )}
        <div className={cn("flex items-center bg-card py-1 text-sm touch-pan-y motion-safe:transition-transform",
          showDelete && "-translate-x-20", !canEdit && "pl-1")}
          onPointerDown={e => {
            suppress.current = false;
            if (canEdit && !editing && e.isPrimary && !(e.target as Element).closest("[data-grip]")) {
              start.current = { x: e.clientX, y: e.clientY };
            }
          }}
          onPointerCancel={() => { start.current = null; }}
          onPointerUp={e => {
            const origin = start.current;
            start.current = null;
            if (!origin) return;
            const dx = e.clientX - origin.x;
            if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(e.clientY - origin.y) * 1.5) {
              suppress.current = true;
              reveal(dx < 0);
            } else if (showDelete) {
              suppress.current = true;
              reveal(false);
            }
          }}
          onClickCapture={e => {
            if (suppress.current && e.detail) { e.preventDefault(); e.stopPropagation(); }
            suppress.current = false;
          }}>
          {canEdit && (
            <button type="button" ref={setActivatorNodeRef} data-grip="" data-testid={`daily-grip-${item.id}`}
              className={cn(icon, "w-7 cursor-grab select-none active:cursor-grabbing")}
              {...attributes} {...listeners} aria-label={`Reorder ${item.text}`} title="Hold and drag to reorder">
              <GripVertical size={16}/>
            </button>
          )}
          <button type="button" role="checkbox" aria-label={item.text} aria-checked={partial ? "mixed" : checked}
            data-testid={`daily-check-${item.id}`} disabled={!canEdit || onHold} onClick={onCheck}
            className="grid h-10 w-9 shrink-0 place-items-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring">
            <span className={cn("grid size-5 place-items-center rounded-md border-2 border-muted-foreground/60",
              task && "size-6", (checked || partial) && "border-emerald-600 bg-emerald-600 text-white")}>
              {partial ? <Minus size={14}/> : checked && <Check size={15} strokeWidth={3}/>}
            </span>
          </button>
          {task && <span className="hidden sm:block mr-2 text-xs font-mono text-muted-foreground">{number}</span>}
          <button type="button" className={cn("min-w-0 flex-1 py-2 px-1 text-left [overflow-wrap:anywhere] whitespace-pre-wrap",
            task && "font-semibold", checked && "text-muted-foreground line-through")}
            aria-expanded={onExpand ? expanded : undefined}
            onClick={editing && canEdit ? onEdit : onExpand ?? onNotes}>{item.text}</button>
          {task && item.steps.length > 0 && (
            <span className="px-1 font-mono text-xs text-muted-foreground">
              {item.steps.filter(s => s.done).length}/{item.steps.length}
            </span>
          )}
          {onExpand && <button type="button" aria-expanded={expanded} aria-label={`Show steps for ${item.text}`}
            className={cn(icon, "w-7")} onClick={onExpand}><ChevronDown size={16} className={expanded ? "" : "-rotate-90"}/></button>}
          <button type="button" className={cn(icon, "relative mr-1", comments && "text-emerald-700 dark:text-emerald-400")}
            aria-label={`Notes for ${item.text}`} data-testid={`daily-notes-${item.id}`} onClick={onNotes}>
            <MessageSquare size={17}/>
            {!!comments && <span className="absolute top-0 right-0 rounded-full bg-emerald-700 text-white text-[10px] px-1">{comments}</span>}
          </button>
        </div>
      </div>
      {canEdit && editing && (
        <div className="flex items-center justify-end gap-1 px-2 pb-1 text-xs">
          <button type="button" className={cn(icon, "flex gap-1 w-auto px-2")} data-testid={`daily-edit-${item.id}`}
            aria-label={`Edit ${item.text}`} onClick={onEdit}><Pencil size={14}/>Edit</button>
          <button type="button" className={cn(icon, "flex gap-1 w-auto px-2 text-destructive")} data-testid={`daily-delete-${item.id}`}
            aria-label={`Delete ${item.text}`} onClick={onDelete}><Trash2 size={14}/>Delete</button>
        </div>
      )}
      {children}
    </div>
  );
}

interface Editor {
  snapshot: Tech;
  parent?: Task;
  item?: Task | Step;
  remove?: boolean;
  text: string;
  warning: string;
  owner: string;
}

const isDone = (task: Task) => task.steps.length ? task.steps.every(s => s.done) : task.done;

export function DailyTasks({ tech, crew, onChange, onNotes, canEdit, onHold, hideDone, collapsed, setCollapsed, editing }: Props) {
  const [editor, setEditor] = useState<Editor | null>(null);
  function edit(parent?: Task, item?: Task | Step, remove = false) {
    setEditor({ snapshot: tech, parent, item, remove, text: item?.text ?? "",
      warning: item && "warning" in item ? item.warning : "", owner: tech.id });
  }
  const update = (tasks: Task[]) => onChange(crew.map(t => t.id === tech.id ? { ...t, tasks } : t));
  const replace = (task: Task) => update(tech.tasks.map(t => task.id === t.id ? task : t));
  const stepsFor = (task: Task, steps: Step[]) =>
    replace({ ...task, steps, done: steps.length > 0 && steps.every(s => s.done) });

  function save() {
    if (!editor || !canEdit) return;
    const { parent, item, remove, owner, warning } = editor;
    if (editor.snapshot !== tech || !crew.some(t => t.id === owner)) return;
    const text = editor.text.trim();
    if (!remove && !text) return;
    const entry = { id: crypto.randomUUID(), text, done: false, comments: [] };
    if (parent) {
      const steps = !item ? [...parent.steps, entry] : remove
        ? parent.steps.filter(s => s.id !== item.id)
        : parent.steps.map(s => s.id === item.id ? { ...s, text } : s);
      stepsFor(parent, steps);
    } else if (remove) {
      update(tech.tasks.filter(t => t.id !== item?.id));
    } else {
      const task = { ...(item && "steps" in item ? item : { ...entry, steps: [] }), text, warning: warning.trim() };
      onChange(crew.map(t => {
        if (t.id === owner) {
          const tasks = item && owner === tech.id
            ? t.tasks.map(old => old.id === item.id ? task : old)
            : [...t.tasks, task];
          return { ...t, tasks };
        }
        return t.id === tech.id ? { ...t, tasks: t.tasks.filter(old => old.id !== item?.id) } : t;
      }));
    }
    setEditor(null);
  }

  const visible = tech.tasks.filter(t => !hideDone || !isDone(t));
  const kind = editor?.parent ? "step" : "task";
  return (
    <>
      <SortList items={visible} move={(a,b) => reorder(tech.tasks, a, b, update)}>
        {visible.map(task => {
          const checked = isDone(task);
          const expanded = !collapsed.has(task.id);
          const steps = task.steps.filter(s => !hideDone || !s.done);
          return (
            <Row key={task.id} item={task} number={tech.tasks.indexOf(task) + 1}
              canEdit={canEdit} onHold={onHold} editing={editing} checked={checked} partial={!checked && task.steps.some(s => s.done)}
              onCheck={() => replace({ ...task, done: !checked, steps: task.steps.map(s => ({ ...s, done: !checked })) })}
              onNotes={() => onNotes(task.id)} onEdit={() => edit(undefined, task)} onDelete={() => edit(undefined, task, true)}
              expanded={expanded} onExpand={() => setCollapsed(prev => {
                const next = new Set(prev);
                if (prev.has(task.id)) next.delete(task.id); else next.add(task.id);
                return next;
              })}>
              {task.warning && <div className="mx-2 mb-2 flex gap-2 rounded-lg bg-amber-500/10 p-2 text-sm text-amber-900 dark:text-amber-300 whitespace-pre-wrap [overflow-wrap:anywhere]">
                <AlertTriangle size={16} className="mt-0.5 shrink-0"/>{task.warning}
              </div>}
              {expanded && (
                <div className="ml-2 sm:ml-7 mr-1">
                  {steps.length > 0 && (
                    <SortList items={steps} move={(a,b) => reorder(task.steps, a, b, next => stepsFor(task, next))}>
                      <div className="border-t divide-y">
                        {steps.map(step => (
                          <Row key={step.id} item={step} canEdit={canEdit} onHold={onHold} editing={editing} checked={step.done}
                            onCheck={() => stepsFor(task, task.steps.map(s => s.id === step.id ? { ...s, done: !s.done } : s))}
                            onNotes={() => onNotes(task.id, step.id)}
                            onEdit={() => edit(task, step)} onDelete={() => edit(task, step, true)}/>
                        ))}
                      </div>
                    </SortList>
                  )}
                  {canEdit && task.steps.length < 150 && (
                    <button type="button" className={add} data-testid={`daily-add-step-${task.id}`} onClick={() => edit(task)}>
                      <Plus size={14}/>Add step
                    </button>
                  )}
                </div>
              )}
            </Row>
          );
        })}
      </SortList>
      {hideDone && !visible.length && !!tech.tasks.length && <p className="py-3 text-sm text-muted-foreground">All tasks complete.</p>}
      {canEdit && tech.tasks.length < 150 && (
        <button type="button" className={cn(add, "w-full border border-dashed border-emerald-600/40 [overflow-wrap:anywhere]")}
          data-testid={`daily-add-task-${tech.id}`} onClick={() => edit()}><Plus size={16}/>Add task for {tech.name}</button>
      )}
      <Dialog open={!!editor} onOpenChange={open => { if (!open) setEditor(null); }}>
        {editor && (
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{editor.remove ? "Delete" : editor.item ? "Edit" : "Add"} {kind}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {editor.remove ? `Remove this ${kind} and all its ${editor.parent ? "comments" : "steps and comments"}?`
                  : editor.parent?.text ?? tech.name}
              </DialogDescription>
            </DialogHeader>
            {editor.remove ? <p className="max-h-48 overflow-auto [overflow-wrap:anywhere] text-sm">{editor.text}</p> : (
              <div className="space-y-4 text-sm">
                <label className="block font-medium">{editor.parent ? "Step" : "Task"}
                  <Textarea autoFocus data-testid="daily-text" value={editor.text} maxLength={2000} className="mt-1"
                    onChange={e => setEditor({ ...editor, text: e.target.value })}/>
                </label>
                {!editor.parent && <>
                  <label className="block font-medium">Important details (optional)
                    <Textarea className="mt-1" placeholder="Dependencies, parts or cautions" maxLength={2000} value={editor.warning}
                      onChange={e => setEditor({ ...editor, warning: e.target.value })}/>
                  </label>
                  {crew.length > 1 && <label className="block font-medium">Technician
                    <select className="mt-1 block w-full rounded-lg border bg-background p-2" value={editor.owner}
                      onChange={e => setEditor({ ...editor, owner: e.target.value })}>
                      {crew.map(t => <option key={t.id} value={t.id} disabled={tech.id !== t.id && t.tasks.length >= 150}>{t.name}</option>)}
                    </select>
                  </label>}
                </>}
              </div>
            )}
            {(editor.snapshot !== tech || !crew.some(t => t.id === editor.owner)) &&
              <p role="alert">This assignment changed. Reopen the editor to review the latest tasks.</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditor(null)}>Cancel</Button>
              <Button type="button" variant={editor.remove ? "destructive" : "default"} onClick={save}
                data-testid={editor.remove ? "daily-confirm-delete" : "daily-save"}
                disabled={!canEdit || editor.snapshot !== tech || !crew.some(t => t.id === editor.owner) || (!editor.remove && !editor.text.trim())}>
                {editor.remove ? "Delete" : editor.item ? "Save changes" : `Add ${kind}`}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
