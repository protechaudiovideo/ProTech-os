import { EditIcon } from "@/components/ds/edit-icon";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ClipboardList, Loader2, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type {
  TechnicianChecklist,
  TechnicianChecklistSection,
  TechnicianChecklistSections,
} from "@shared/schema/projects";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
import { useFeatureSettings } from "@/pages/projects-app/hooks/use-feature-settings";
import { FeatureUnavailable } from "@/pages/projects-app/components/feature-gate";

interface ChecklistResponse {
  checklist: TechnicianChecklist | null;
  needsGeneration: boolean;
  stale: boolean;
  pendingExpired: boolean;
  generationDiscarded?: boolean;
}

function cloneSections(sections: unknown): TechnicianChecklistSections {
  return JSON.parse(JSON.stringify(sections || [])) as TechnicianChecklistSections;
}

export function TechnicianChecklist({ projectId, scopeOfWork }: {
  projectId: string;
  scopeOfWork?: string | null;
}) {
  const { toast } = useToast();
  const { user, isLoading: authLoading } = useAuth();
  const { features, isLoading: featureSettingsLoading, isError: featureSettingsError } = useFeatureSettings();
  // Keep the section visible on project detail so existing scoped projects
  // receive their one-time draft generation without requiring a hidden click.
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<TechnicianChecklistSections>([]);
  const autoAttempted = useRef<string | null>(null);
  const canEdit = !authLoading && Boolean(
    user?.role && ["admin", "manager", "user", "technician"].includes(user.role.toLowerCase()),
  );
  const aiChecklistEnabled = Boolean(features?.ai_checklist);
  const canGenerate = canEdit && !featureSettingsLoading && !featureSettingsError && aiChecklistEnabled;
  const {
    data,
    isLoading,
    isError,
  } = useQuery<ChecklistResponse>({
    queryKey: ["/api/projects", projectId, "technician-checklist"],
    enabled: Boolean(projectId),
  });

  const saveMutation = useMutation({
    mutationFn: async (sections: TechnicianChecklistSections) => {
      const response = await apiRequest("PATCH", `/api/projects/${projectId}/technician-checklist`, {
        sections,
        revision: data?.checklist?.revision,
      });
      return response.json() as Promise<ChecklistResponse>;
    },
    onSuccess: (next) => {
      queryClient.setQueryData(["/api/projects", projectId, "technician-checklist"], next);
      setDraft(cloneSections(next.checklist?.sections));
      setEditing(false);
      toast({ title: "Checklist saved", description: "Your technician checklist changes were saved." });
    },
    onError: (error: Error) => {
      if (error.message.startsWith("409:")) {
        setEditing(false);
        queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "technician-checklist"] });
      }
      toast({ title: "Could not save checklist", description: error.message, variant: "destructive" });
    },
  });

  const generateMutation = useMutation({
    mutationFn: async (force: boolean) => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${projectId}/technician-checklist/generate`,
        { force },
      );
      return response.json() as Promise<ChecklistResponse>;
    },
    onSuccess: (next) => {
      queryClient.setQueryData(["/api/projects", projectId, "technician-checklist"], next);
      setDraft(cloneSections(next.checklist?.sections));
      toast({
        title: next.generationDiscarded ? "Checklist changed while generating" : "Checklist ready",
        description: next.generationDiscarded
          ? "The newer saved checklist was preserved."
          : "Review the generated draft before installation.",
      });
    },
    onError: (error: Error) => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "technician-checklist"] });
      toast({
        title: "Could not generate checklist",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  useEffect(() => {
    if (!editing && data?.checklist) setDraft(cloneSections(data.checklist.sections));
  }, [data?.checklist?.id, data?.checklist?.updatedAt, editing]);

  useEffect(() => {
    // Lazy generation is intentionally one-shot per project/scope. The
    // persisted failed row and explicit Retry action handle failures.
    if (
      open &&
      data?.needsGeneration &&
      scopeOfWork?.trim() &&
      canGenerate &&
      autoAttempted.current !== projectId &&
      !generateMutation.isPending
    ) {
      autoAttempted.current = projectId;
      generateMutation.mutate(false);
    }
  }, [open, data?.needsGeneration, projectId, scopeOfWork, canGenerate, generateMutation.isPending]);

  const updateSection = (sectionIndex: number, updates: Partial<TechnicianChecklistSection>) => {
    setDraft((current) => current.map((section, index) => (
      index === sectionIndex ? { ...section, ...updates } : section
    )));
  };

  const updateTask = (sectionIndex: number, taskIndex: number, text: string) => {
    setDraft((current) => current.map((section, index) => index === sectionIndex
      ? {
          ...section,
          tasks: section.tasks.map((task, taskPosition) =>
            taskPosition === taskIndex ? { ...task, text } : task
          ),
        }
      : section));
  };

  const toggleTask = (sectionIndex: number, taskIndex: number, completed: boolean) => {
    const next = draft.map((section, index) => index === sectionIndex
      ? {
          ...section,
          tasks: section.tasks.map((task, taskPosition) =>
            taskPosition === taskIndex ? { ...task, completed } : task
          ),
        }
      : section);
    setDraft(next);
    if (!editing) saveMutation.mutate(next);
  };

  const addSection = () => {
    setDraft((current) => [...current, {
      id: `section-${Date.now()}`,
      title: "New section",
      why: "Inferred: add the reason for this section.",
      whyInferred: true,
      tasks: [],
    }]);
  };

  const addTask = (sectionIndex: number) => {
    setDraft((current) => current.map((section, index) => index === sectionIndex
      ? {
          ...section,
          tasks: [...section.tasks, {
            id: `task-${Date.now()}`,
            text: "New installation task",
            completed: false,
          }],
        }
      : section));
  };

  const removeTask = (sectionIndex: number, taskIndex: number) => {
    setDraft((current) => current.map((section, index) => index === sectionIndex
      ? { ...section, tasks: section.tasks.filter((_task, position) => position !== taskIndex) }
      : section));
  };

  const removeSection = (sectionIndex: number) => {
    setDraft((current) => current.filter((_section, index) => index !== sectionIndex));
  };

  const regenerate = () => {
    if (!confirm("Regenerate the checklist and overwrite its current sections? Local checklist edits will be replaced.")) return;
    generateMutation.mutate(true);
  };

  const tasks = draft.flatMap(section => section.tasks);
  const completed = tasks.filter(task => task.completed).length;

  return (
    <div>
      {/* D-51: a row in the job's grouped summary; the checklist opens under it. */}
      <button
        type="button"
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left md:min-h-11 md:gap-3 md:px-4 hover:bg-muted/40 active:bg-muted/60"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        data-testid="button-toggle-technician-checklist"
      >
        <ClipboardList className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[13px] font-medium md:text-[15px] md:leading-[22px]">Technician Checklist
          <span aria-live="polite" className="ml-1.5 inline-block text-xs font-normal tabular-nums text-muted-foreground">
            {tasks.length > 0 && <>{completed}/{tasks.length} done</>}
          </span>
        </span>
        {data?.checklist?.status === "draft" && <Badge variant="outline" className="text-[10px]">Draft</Badge>}
        {data?.stale && <Badge variant="secondary" className="text-[10px]">Scope changed</Badge>}
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <div className="space-y-3 px-3 pb-3 pt-1 md:space-y-4 md:px-4">
            {isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-5 w-48" />
                <Skeleton className="h-20 w-full" />
              </div>
            ) : isError ? (
              <Alert variant="destructive">
                <AlertDescription>Could not load the technician checklist. Please refresh to try again.</AlertDescription>
              </Alert>
            ) : !scopeOfWork?.trim() ? (
              <p className="text-sm text-muted-foreground">Add a scope of work to generate a technician checklist.</p>
            ) : generateMutation.isPending || (canGenerate && data?.checklist?.status === "pending" && !data.pendingExpired) ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Creating a concise checklist draft from the scope…
              </div>
            ) : (data?.checklist?.status === "failed" || data?.pendingExpired) && draft.length === 0 ? (
              <div className="space-y-3">
                <Alert variant="destructive">
                  <AlertDescription>
                    {data?.pendingExpired
                      ? "Checklist generation did not finish. Retry to start a new generation."
                      : data?.checklist?.generationError || "Checklist generation failed. Your scope was not changed."}
                  </AlertDescription>
                </Alert>
                {canGenerate && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (draft.length > 0 && !confirm("Retry and overwrite the current checklist sections?")) return;
                      generateMutation.mutate(true);
                    }}
                    disabled={generateMutation.isPending}
                    data-testid="button-retry-technician-checklist"
                  >
                    <RefreshCw className="h-4 w-4 mr-2" /> Retry generation
                  </Button>
                )}
              </div>
            ) : (
              <>
                {(data?.checklist?.status === "failed" || data?.pendingExpired) && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {data?.pendingExpired
                        ? "Checklist generation did not finish. Existing checklist content was preserved; retry to generate again."
                        : data?.checklist?.generationError || "Regeneration failed. Existing checklist edits were preserved."}
                    </AlertDescription>
                  </Alert>
                )}
                {!aiChecklistEnabled && !featureSettingsLoading && (
                  <FeatureUnavailable
                    featureLabel="AI checklist generation"
                    description="Existing checklist content remains readable and editable. New generation and regeneration are disabled."
                  />
                )}
                {data?.stale && (
                  <Alert>
                    <AlertDescription>
                      The scope changed after this checklist was generated. Existing checklist edits are preserved; regenerate only if you want to replace them.
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-col justify-between gap-2 md:gap-3 xl:flex-row xl:items-center">
                  <p className="text-xs leading-4 text-muted-foreground md:text-sm">Draft checklist. Verify each task against the project.</p>
                  <div className="flex gap-2 shrink-0 max-md:grid max-md:grid-cols-2 max-md:[&_button]:h-9 max-md:[&_button]:gap-1 max-md:[&_button]:px-1 max-md:[&_button]:text-xs max-md:[&_svg]:mr-0 max-md:[&_svg]:size-3.5">
                    {editing && canEdit ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setDraft(cloneSections(data?.checklist?.sections));
                            setEditing(false);
                          }}
                          disabled={saveMutation.isPending}
                          data-testid="button-cancel-technician-checklist"
                        >
                          <X className="h-4 w-4 mr-1" /> Cancel
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => saveMutation.mutate(draft)}
                          disabled={saveMutation.isPending}
                          data-testid="button-save-technician-checklist"
                        >
                          {saveMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                          Save
                        </Button>
                      </>
                    ) : canEdit ? (
                      <>
                        <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="button-edit-technician-checklist">
                          <EditIcon /> Edit
                        </Button>
                        <Button variant="outline" size="sm" onClick={regenerate} disabled={generateMutation.isPending} data-testid="button-regenerate-technician-checklist">
                          <RefreshCw className="h-4 w-4 mr-1" /> Regenerate
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
                {draft.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {data?.needsGeneration && !canGenerate
                      ? "No checklist has been generated yet. An editor can generate one from this scope."
                      : "No checklist tasks were supported by the scope."}
                  </p>
                ) : (
                  <div className="space-y-4 md:space-y-5">
                    {draft.map((section, sectionIndex) => (
                      <div key={section.id} className="space-y-2">
                        {editing ? (
                          <div className="flex items-center gap-2">
                            <Input
                              value={section.title}
                              onChange={(event) => updateSection(sectionIndex, { title: event.target.value })}
                              className="font-semibold"
                              aria-label={`Checklist section ${sectionIndex + 1} title`}
                            />
                            <Button
                              variant="ghost"
                              size="icon"
                              className="shrink-0 text-muted-foreground"
                              onClick={() => removeSection(sectionIndex)}
                              aria-label={`Remove section ${section.title}`}
                              data-testid={`button-remove-checklist-section-${sectionIndex}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        ) : (
                          <h3 className="text-sm font-semibold">{section.title}</h3>
                        )}
                        {editing ? (
                          <div className="space-y-1">
                            <label className="text-xs font-medium text-muted-foreground">Why</label>
                            <Textarea
                              value={section.why}
                              onChange={(event) => updateSection(sectionIndex, { why: event.target.value })}
                              className="min-h-[56px] text-xs"
                              aria-label={`Why ${section.title}`}
                            />
                          </div>
                        ) : (
                          section.why?.trim() && <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground/70">Why:</span> {section.why}</p>
                        )}
                        <div className="divide-y divide-line pl-1 md:space-y-2 md:divide-y-0">
                          {section.tasks.map((task, taskIndex) => (
                            <div key={task.id} className="flex items-start gap-2 max-md:min-h-10 max-md:items-center max-md:gap-2.5">
                              <Checkbox
                                checked={task.completed}
                                onCheckedChange={(checked) => toggleTask(sectionIndex, taskIndex, checked === true)}
                                disabled={!canEdit || saveMutation.isPending}
                                id={`task-${projectId}-${task.id}`}
                                className="mt-0.5 max-md:after:absolute max-md:after:-inset-3"
                                aria-label={`Complete task: ${task.text}`}
                              />
                              {editing ? (
                                <>
                                  <Input
                                    value={task.text}
                                    onChange={(event) => updateTask(sectionIndex, taskIndex, event.target.value)}
                                    className="h-8 text-sm"
                                    aria-label={`Checklist task ${taskIndex + 1}`}
                                  />
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 max-md:size-11 shrink-0 text-muted-foreground"
                                    onClick={() => removeTask(sectionIndex, taskIndex)}
                                    aria-label={`Remove task ${task.text}`}
                                    data-testid={`button-remove-checklist-task-${sectionIndex}-${taskIndex}`}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </>
                              ) : (
                                <label htmlFor={`task-${projectId}-${task.id}`} className={`min-w-0 flex-1 break-words text-[13px] leading-5 max-md:py-2.5 md:text-sm ${task.completed ? "line-through text-muted-foreground" : ""}`}>{task.text}</label>
                              )}
                            </div>
                          ))}
                        </div>
                        {editing && (
                          <Button variant="ghost" size="sm" className="text-xs" onClick={() => addTask(sectionIndex)}>
                            <Plus className="h-3.5 w-3.5 mr-1" /> Add task
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {editing && (
                  <Button variant="outline" size="sm" onClick={addSection}>
                    <Plus className="h-4 w-4 mr-1" /> Add section
                  </Button>
                )}
              </>
            )}
        </div>
      )}
    </div>
  );
}
