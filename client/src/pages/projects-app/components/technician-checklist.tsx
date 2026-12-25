import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { SectionPicker } from "@/components/ui/section-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fieldLabelClass, nativeSelectClass } from "@/components/ui/kit-styles";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "../hooks/use-auth";
import { useFeatureSettings } from "../hooks/use-feature-settings";
import { apiRequest, queryClient } from "../lib/queryClient";
import { DailyTasks } from "./daily-tasks";
import { DailyNotes } from "./daily-notes";
import type {
  Day,
  Tech,
  Step,
  Comment,
} from "@shared/projects/daily-checklist";
import type { TechnicianChecklistSections } from "@shared/schema/projects";

type Plans = { days: Day[]; technicians: string[]; workRelease?: "pending_deposit" | "released" };
type Source = {
  checklist?: { sections?: TechnicianChecklistSections; status: string };
  stale?: boolean;
  pendingExpired?: boolean;
};
const accent = "text-emerald-700 dark:text-emerald-400";
const dayDate = (date: string) => new Date(date + "T12:00:00");
const formatDate = (date: string) =>
  dayDate(date).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function count(crew: Tech[]) {
  const rows = crew.flatMap((t) =>
    t.tasks.flatMap<Step>((task) => (task.steps.length ? task.steps : [task])),
  );
  const done = rows.filter((s) => s.done).length;
  return {
    done,
    total: rows.length,
    label: done + "/" + rows.length,
    percent: rows.length ? Math.round((100 * done) / rows.length) : 0,
  };
}
function summary(project: string, day: Day) {
  const line = (s: Step) => (s.done ? "☑ " : "☐ ") + s.text;
  return [
    project +
      " · " +
      formatDate(day.date) +
      " · " +
      count(day.crew).label +
      " checked",
    day.critical,
    ...day.crew.flatMap((t) => [
      "\n*" + t.name + "* · " + count([t]).label,
      t.summary,
      ...t.tasks.flatMap((task) => [
        line(task),
        task.warning,
        ...task.steps.map((s) => "   " + line(s)),
      ]),
    ]),
  ]
    .filter(Boolean)
    .join("\n");
}

export function TechnicianChecklist({
  projectId,
  projectName,
  photoJobId,
  scopeOfWork,
}: {
  projectId: string;
  projectName: string;
  photoJobId: string | null;
  scopeOfWork?: string | null;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const { features } = useFeatureSettings();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState(false);
  const [hideDone, setHide] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [editor, setEditor] = useState<Tech | "details" | null>(null);
  const [notes, setNotes] = useState<{ taskId: string; stepId?: string }>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const key = ["/api/projects", projectId, "daily-checklist"];
  const sourceKey = ["/api/projects", projectId, "technician-checklist"];
  const plans = useQuery<Plans>({
    queryKey: key,
    staleTime: 15000,
    refetchOnWindowFocus: !open,
    refetchInterval:
      open && !busy && !editor && !editing && !notes ? 30000 : false,
  });
  const source = useQuery<Source>({ queryKey: sourceKey });
  const days = plans.data?.days ?? [];
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/New_York",
  }).format(new Date());
  const dates = days.map((d) => d.date).sort();
  const date =
    selected || (dates.includes(today) ? today : dates.at(-1)) || today;
  const day: Day = days.find((d) => d.date === date) ?? {
    date,
    revision: 0,
    crew: [],
    critical: "",
    intent: "",
  };
  const previous = dates.filter((d) => d < date).at(-1);
  const next = dates.find((d) => d > date);
  const { crew } = day;
  const total = count(crew);
  const all = crew.flatMap((t) => t.tasks);
  const task = all.find((t) => t.id === notes?.taskId);
  const thread = notes?.stepId
    ? task?.steps.find((s) => s.id === notes.stepId)
    : task;
  const sections = source.data?.checklist?.sections ?? [];
  const saved = sections.flatMap((s) => s.tasks);
  const editable = user?.role === "admin" || user?.role === "manager";
  const canEdit = editable && !busy;
  const onHold = plans.data?.workRelease === "pending_deposit";
  const visible = crew.some((t) => t.id === filter)
    ? crew.filter((t) => t.id === filter)
    : crew;
  const technicianFilter = visible === crew ? "" : filter;
  const technicianOptions = [
    { value: "", label: `Everyone ${total.label}` },
    ...crew.map((t) => ({ value: t.id, label: `${t.name} ${count([t]).label}` })),
  ];
  function choose(value: string) {
    if (!value || busy) return;
    setSelected(value);
    setFilter("");
    setHide(false);
    setEditing(false);
    setCollapsed(new Set());
    setNotes(undefined);
    setError("");
  }
  async function save(change: Partial<Day>) {
    if (!editable || lock.current) return false;
    setError("");
    lock.current = true;
    setBusy(true);
    try {
      await queryClient.cancelQueries({ queryKey: key });
      const updated: Day = await (
        await apiRequest("PUT", key.join("/"), { ...day, ...change })
      ).json();
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<Plans>(key, (old) => ({
        workRelease: old?.workRelease,
        technicians: old?.technicians ?? [],
        days: [...(old?.days ?? []).filter((d) => d.date !== date), updated],
      }));
      setSelected(date);
      return true;
    } catch (e) {
      if ((e as { status?: number }).status === 423) {
        await plans.refetch();
        setError("The deposit must clear before you can complete tasks.");
        return false;
      }
      const conflict = (e as { status?: number }).status === 409;
      if (conflict) {
        setEditor(null);
        await plans.refetch();
      }
      const message = conflict
        ? "Another technician updated this day. Review the latest changes and try again."
        : "Change not saved. Check your connection and the entry length, then try again.";
      setError(message);
      toast({ title: message, variant: "destructive" });
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function post(comment: Comment) {
    if (!thread || !task) return Promise.resolve(false);
    const comments = [...thread.comments, comment];
    return save({
      crew: crew.map((t) => ({
        ...t,
        tasks: t.tasks.map((a) =>
          a !== task
            ? a
            : thread === task
              ? { ...a, comments }
              : {
                  ...a,
                  steps: a.steps.map((s) =>
                    s === thread ? { ...s, comments } : s,
                  ),
                },
        ),
      })),
    });
  }
  async function generate() {
    setBusy(true);
    try {
      const result: Source = await (
        await apiRequest("POST", sourceKey.join("/") + "/generate", {
          force: !!source.data?.checklist,
        })
      ).json();
      queryClient.setQueryData(sourceKey, result);
      if (!result.checklist?.sections?.length)
        setError(
          "No tasks generated. Add a technician to build a day manually.",
        );
    } catch {
      setError("Could not generate tasks. You can still add them manually.");
      await source.refetch();
    } finally {
      setBusy(false);
    }
  }
  function usePrevious() {
    const tech: Tech = {
      id: crypto.randomUUID(),
      name: "Unassigned",
      summary: "",
      tasks: sections.map((section) => ({
        id: crypto.randomUUID(),
        text: section.title,
        warning: section.why,
        comments: [],
        done:
          section.tasks.length > 0 && section.tasks.every((t) => t.completed),
        steps: section.tasks.map((t) => ({
          id: crypto.randomUUID(),
          text: t.text,
          done: t.completed,
          comments: [],
        })),
      })),
    };
    void save({ crew: [tech] });
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(summary(projectName, day));
      toast({ title: "Checklist copied for Slack" });
    } catch {
      toast({ title: "Clipboard access unavailable", variant: "destructive" });
    }
  }
  return (
    <>
      <button
        type="button"
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left md:min-h-11 md:gap-3 md:px-4 hover:bg-muted/40"
        onClick={() => {
          setSelected(
            plans.data
              ? dates.includes(today)
                ? today
                : dates.at(-1) || today
              : "",
          );
          setError("");
          setFilter("");
          setHide(false);
          setCollapsed(new Set());
          setEditing(false);
          setOpen(true);
          void plans.refetch();
        }}
        data-testid="button-toggle-technician-checklist"
      >
        <ClipboardList className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-[13px] font-medium md:text-[15px]">
          Technician Checklist
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {day.revision
            ? dayDate(date).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
              }) +
              " · " +
              total.label
            : saved.length
              ? saved.filter((t) => t.completed).length +
                "/" +
                saved.length +
                " done"
              : ""}
        </span>
        <ChevronRight className="size-4 text-muted-foreground" />
      </button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) {
            setOpen(v);
            setSelected("");
            setEditor(null);
            setNotes(undefined);
          }
        }}
      >
        <DialogContent
          className="block w-[calc(100%-1rem)] max-w-3xl overflow-x-hidden bg-background p-3 sm:p-6 text-sm"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="pr-9">
            <p
              className={
                "text-xs font-semibold uppercase tracking-widest break-words " +
                accent
              }
            >
              {projectName}
            </p>
            <DialogTitle className="mt-1 text-xl font-bold tracking-tight sm:text-2xl">
              Technician checklist
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            Daily installation tasks and technician assignments for{" "}
            {projectName}
          </DialogDescription>
          {plans.isLoading ? (
            <p className="py-5">Loading checklist…</p>
          ) : !plans.data?.days ? (
            <Button type="button" size="sm" variant="outline" className="px-2" onClick={() => plans.refetch()}>
              Retry loading checklist
            </Button>
          ) : (
            <>
              {onHold && (
                <p role="status" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
                  <strong>Draft plan · Deposit pending</strong>
                  <span className="block">Plan assignments now. Task completion unlocks when the deposit clears.</span>
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-1">
                <Button
                  type="button" size="icon" variant="outline" className="size-8"
                  aria-label="Previous day"
                  disabled={!previous || busy}
                  onClick={() => choose(previous!)}
                >
                  <ChevronLeft size={16} />
                </Button>
                <Button asChild size="sm" variant="outline" className="relative px-2 focus-within:ring-2 focus-within:ring-ring">
                  <label>
                    <CalendarDays size={15} />
                    {formatDate(date)}
                    <input
                      aria-label="Checklist date"
                      type="date"
                      value={date}
                      disabled={busy}
                      onChange={(e) => choose(e.target.value)}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full"
                    />
                  </label>
                </Button>
                <Button
                  type="button" size="icon" variant="outline" className="size-8"
                  aria-label="Next day"
                  disabled={!next || busy}
                  onClick={() => choose(next!)}
                >
                  <ChevronRight size={16} />
                </Button>
                {date !== today && (
                  <Button
                    type="button" size="sm" variant="outline" className="px-2"
                    disabled={busy}
                    onClick={() => choose(today)}
                  >
                    Today
                  </Button>
                )}
                {dates.length > 0 && (
                  <select
                    aria-label="Saved days"
                    className={nativeSelectClass + " max-w-32"}
                    value=""
                    disabled={busy}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="" disabled>
                      Saved days
                    </option>
                    {dates.map((d) => (
                      <option key={d} value={d}>
                        {formatDate(d)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <p
                className="mt-2 text-xs text-muted-foreground"
                aria-live="polite"
              >
                {total.done} of {total.total} checked{" "}
                {busy
                  ? " · Saving…"
                  : day.updatedAt
                    ? " · Updated " +
                      new Date(day.updatedAt).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : ""}
              </p>
              {error && (
                <p role="alert" className="mt-2 text-destructive">
                  {error}
                </p>
              )}
              {day.critical && (
                <details
                  open
                  className="mt-3 rounded-xl bg-amber-500/10 p-3 text-amber-900 dark:text-amber-300"
                >
                  <summary className="cursor-pointer font-semibold">
                    <TriangleAlert className="mr-1 inline size-4" />
                    Critical details
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    {day.critical}
                  </p>
                </details>
              )}
              {day.intent && (
                <details className="mt-2 rounded-xl bg-muted p-3">
                  <summary className="cursor-pointer font-medium">
                    System intent
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    {day.intent}
                  </p>
                </details>
              )}
              {crew.length > 0 && (
                <div className="mt-4 flex items-center gap-3 text-xs font-medium">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      style={{ width: total.percent + "%" }}
                      className="h-full rounded-full bg-emerald-500"
                    />
                  </div>
                  {total.percent}%
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {crew.length > 0 && (
                  <SectionPicker
                    label="Technicians"
                    value={technicianFilter}
                    options={technicianOptions}
                    onValueChange={setFilter}
                  />
                )}
                {editable && (
                  <Button
                    type="button" variant="secondary" size="sm"
                    disabled={busy}
                    onClick={() =>
                      setEditor({ id: "", name: "", summary: "", tasks: [] })
                    }
                  >
                    <Plus size={15} />
                    Technician
                  </Button>
                )}
                {crew.length > 0 && (
                  <>
                    <Button
                      type="button" size="sm" variant={hideDone ? "secondary" : "outline"} className="px-2"
                      aria-pressed={hideDone}
                      onClick={() => setHide(!hideDone)}
                    >
                      Hide completed
                    </Button>
                    <Button
                      type="button" size="sm" variant="outline" className="px-2"
                      onClick={() =>
                        setCollapsed(
                          collapsed.size
                            ? new Set()
                            : new Set(all.map((t) => t.id)),
                        )
                      }
                    >
                      {collapsed.size ? "Expand all" : "Collapse all"}
                    </Button>
                    <Button type="button" size="sm" variant="outline" className="px-2" onClick={copy}>
                      <Copy size={14} />
                      Copy for Slack
                    </Button>
                    {editable && (
                      <Button
                        type="button" size="sm" variant={editing ? "secondary" : "outline"} className="px-2"
                        aria-pressed={editing}
                        onClick={() => setEditing(!editing)}
                      >
                        {editing ? "Done editing" : "Edit"}
                      </Button>
                    )}
                  </>
                )}
                {editable && (
                  <Button
                    type="button" size="sm" variant="outline" className="px-2"
                    disabled={busy}
                    onClick={() => setEditor("details")}
                  >
                    <EditIcon />
                    Day details
                  </Button>
                )}
              </div>
              {!crew.length && (
                <div className="my-4 rounded-xl border border-dashed p-5 text-center">
                  <p className="font-semibold">No assignments for this day</p>
                  {editable && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      Choose a date and add a technician to start assigning
                      tasks.
                    </p>
                  )}
                  {editable &&
                    !!features?.ai_checklist &&
                    !!scopeOfWork?.trim() &&
                    !sections.length &&
                    source.data && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-3"
                        disabled={busy}
                        onClick={generate}
                      >
                        Draft from scope
                      </Button>
                    )}
                </div>
              )}
              {visible.map((t) => (
                <section key={date + t.id} className="mt-5 min-w-0">
                  <div className="mb-1 flex items-center gap-2">
                    <h3 className="min-w-0 break-words text-lg font-semibold">
                      {t.name}
                    </h3>
                    {canEdit && editing && (
                      <Button
                        type="button" size="icon" variant="outline" className="size-8"
                        aria-label={"Edit " + t.name}
                        onClick={() => setEditor(t)}
                      >
                        <EditIcon />
                      </Button>
                    )}
                    <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
                      {count([t]).label}
                    </span>
                    <div className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-emerald-500"
                        style={{ width: count([t]).percent + "%" }}
                      />
                    </div>
                  </div>
                  {t.summary && (
                    <p className="mb-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                      {t.summary}
                    </p>
                  )}
                  <DailyTasks
                    onHold={onHold}
                    tech={t}
                    crew={crew}
                    canEdit={canEdit}
                    onChange={(crew) => void save({ crew })}
                    onNotes={(taskId, stepId) => setNotes({ taskId, stepId })}
                    hideDone={hideDone}
                    collapsed={collapsed}
                    setCollapsed={setCollapsed}
                    editing={editing}
                  />
                </section>
              ))}
              {sections.length > 0 && (
                <details
                  open={!days.length}
                  className="mt-4 rounded-xl border p-3"
                >
                  <summary className="cursor-pointer font-semibold">
                    Original project checklist ·{" "}
                    {saved.filter((t) => t.completed).length}/{saved.length}
                  </summary>
                  {source.data?.stale && (
                    <p>
                      The project scope has changed since this checklist was
                      created.
                    </p>
                  )}
                  {canEdit && !crew.length && (
                    <Button
                      className="my-2"
                      variant="outline"
                      size="sm"
                      onClick={usePrevious}
                    >
                      Copy to {formatDate(date)}
                    </Button>
                  )}
                  {sections.map((s) => (
                    <div key={s.id} className="mt-3 break-words">
                      <strong>{s.title}</strong>
                      <p className="text-muted-foreground">{s.why}</p>
                      {s.tasks.map((t) => (
                        <p key={t.id}>
                          {t.completed ? "☑" : "☐"} {t.text}
                        </p>
                      ))}
                    </div>
                  ))}
                </details>
              )}
              {source.isError && (
                <Button type="button" size="sm" variant="outline" className="px-2" onClick={() => source.refetch()}>
                  Retry loading original checklist
                </Button>
              )}
              {editor && (
                <DayEditor
                  key={editor === "details" ? "details" : editor.id}
                  day={day}
                  editor={editor}
                  names={plans.data.technicians ?? []}
                  busy={busy}
                  close={() => setEditor(null)}
                  save={async (change) => {
                    if (await save(change)) {
                      setEditor(null);
                      setFilter("");
                    }
                  }}
                />
              )}
              {thread && (
                <DailyNotes
                  key={thread.id}
                  projectId={projectId}
                  photoJobId={photoJobId}
                  text={thread.text}
                  comments={thread.comments}
                  canEdit={canEdit}
                  onClose={() => setNotes(undefined)}
                  onPost={post}
                />
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function DayEditor({
  day,
  editor,
  names,
  busy,
  save,
  close,
}: {
  day: Day;
  editor: Tech | "details";
  names: string[];
  busy: boolean;
  save: (change: Partial<Day>) => void;
  close: () => void;
}) {
  const details = editor === "details";
  const [first, setFirst] = useState(details ? day.critical : editor.name);
  const [second, setSecond] = useState(details ? day.intent : editor.summary);
  const duplicate =
    !details &&
    day.crew.some(
      (t) =>
        t.id !== editor.id &&
        t.name.toLowerCase() === first.trim().toLowerCase(),
    );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent>
        <DialogTitle>
          {details
            ? "Day details"
            : editor.id
              ? "Edit technician"
              : "Add technician"}
        </DialogTitle>
        <DialogDescription>{formatDate(day.date)}</DialogDescription>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (details)
              return save({ critical: first.trim(), intent: second.trim() });
            if (!first.trim() || duplicate) return;
            const tech = {
              ...editor,
              id: editor.id || crypto.randomUUID(),
              name: first.trim(),
              summary: second.trim(),
            };
            save({
              crew: editor.id
                ? day.crew.map((t) =>
                    t.id === editor.id
                      ? { ...t, name: tech.name, summary: tech.summary }
                      : t,
                  )
                : [...day.crew, tech],
            });
          }}
        >
          {details ? (
            <label className={fieldLabelClass + " text-sm"}>
              Critical details
              <Textarea
                rows={5}
                value={first}
                maxLength={10000}
                placeholder="Priorities, dependencies or work on hold"
                onChange={(e) => setFirst(e.target.value)}
              />
            </label>
          ) : (
            <label className={fieldLabelClass + " text-sm"}>
              Technician name
              <Input
                list="crew-names"
                required
                maxLength={120}
                value={first}
                onChange={(e) => setFirst(e.target.value)}
              />
              <datalist id="crew-names">
                {names.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              {duplicate && <span role="alert">Already on this day</span>}
            </label>
          )}
          <label className={fieldLabelClass + " text-sm"}>
            {details ? "System intent" : "Responsibilities"}
            <Textarea
              value={second}
              maxLength={details ? 10000 : 500}
              onChange={(e) => setSecond(e.target.value)}
              placeholder={
                details
                  ? "How should the finished system work?"
                  : "Rooms, equipment or areas of focus"
              }
            />
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!details &&
              editor.id &&
              !day.crew.find((t) => t.id === editor.id)?.tasks.length && (
                <Button
                  type="button"
                  disabled={busy}
                  variant="destructive" size="sm" className="mr-auto whitespace-normal"
                  onClick={() =>
                    save({ crew: day.crew.filter((t) => t.id !== editor.id) })
                  }
                >
                  Remove technician
                </Button>
              )}
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button disabled={busy || duplicate || (!details && !first.trim())}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
