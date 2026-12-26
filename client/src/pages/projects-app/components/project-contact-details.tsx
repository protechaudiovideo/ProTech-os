import { justCallHref } from '@/lib/justcall';
import { EditIcon } from "@/components/ds/edit-icon";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Contact, Mail, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/pages/projects-app/lib/queryClient";
import type { ProjectWithStats } from "@shared/schema/projects";

const contactFields = [
  { key: "clientName", label: "Contact name", maxLength: 255, type: "text", testId: "client-name" },
  { key: "clientPhone", label: "Contact phone", maxLength: 50, type: "tel", testId: "client-phone" },
  { key: "clientEmail", label: "Contact email", maxLength: 255, type: "text", testId: "client-email" },
  // Plain multi-line text: stored addresses can contain line breaks.
  { key: "siteAddress", label: "Site address", maxLength: undefined, type: "textarea", testId: "site-address" },
] as const;

type ContactKey = (typeof contactFields)[number]["key"];
type ContactDraft = Record<ContactKey, string>;
type ContactUpdates = Partial<Record<ContactKey, string | null>>;

function contactDraft(project: ProjectWithStats): ContactDraft {
  return {
    clientName: project.clientName ?? "",
    clientPhone: project.clientPhone ?? "",
    clientEmail: project.clientEmail ?? "",
    siteAddress: project.siteAddress ?? "",
  };
}

export function ProjectContactDetails({ project }: { project: ProjectWithStats }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => contactDraft(project));
  const [baseline, setBaseline] = useState(draft);
  const [saved, setSaved] = useState(false);
  const saveContact = useMutation({
    mutationFn: async (updates: ContactUpdates) => {
      await apiRequest("PATCH", `/api/projects/${project.id}`, updates);
      return updates;
    },
    onSuccess: (updates) => {
      // Patch only the fields sent, retaining statistics and unrelated edits.
      queryClient.setQueryData<ProjectWithStats>(
        ["/api/projects", project.id],
        (current) => current ? { ...current, ...updates } : current,
      );
      queryClient.setQueryData<ProjectWithStats[]>(
        ["/api/projects"],
        (current) => current?.map((item) =>
          item.id === project.id ? { ...item, ...updates } : item,
        ),
      );
      setEditing(false);
      setSaved(true);
    },
  });

  const beginEditing = () => {
    const initial = contactDraft(project);
    setDraft(initial);
    setBaseline(initial);
    setSaved(false);
    saveContact.reset();
    setEditing(true);
  };

  return (
    <section
      aria-label="Contact details"
      data-testid="project-contact-details"
    >
      {/* D-51: one row in the job's grouped summary: name under the label, call and email one tap away. */}
      <div className="flex min-h-10 items-center gap-1 pr-1.5 md:min-h-11 md:pr-2">
        <Button surface="item"
          type="button"
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2 py-2 pl-3 md:min-h-11 md:gap-3 md:pl-4 text-left hover:bg-muted/40 active:bg-muted/60"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          aria-controls={`contact-details-${project.id}`}
          data-testid="button-toggle-contact-details"
        >
          <Contact className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 max-md:flex max-md:items-baseline max-md:gap-2">
            <span className="block shrink-0 text-[13px] font-medium md:text-[15px] md:leading-[22px]">Contact Info</span>
            {!open && (
              <span className="block truncate text-xs md:text-[13px] leading-[18px] max-[355px]:hidden text-muted-foreground">
                {project.clientName?.trim() || "No contact yet"}
              </span>
            )}
          </span>
        </Button>
        {!open && project.clientPhone?.trim() && (
          <a
            href={justCallHref(project.clientPhone)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-primary hover:bg-muted/60"
            aria-label={`Call ${project.clientPhone}`}
          >
            <Phone className="h-4 w-4" />
          </a>
        )}
        {!open && project.clientEmail?.trim() && (
          <a
            href={`mailto:${project.clientEmail}`}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-primary hover:bg-muted/60"
            aria-label={`Email ${project.clientEmail}`}
          >
            <Mail className="h-4 w-4" />
          </a>
        )}
        <span
          className="flex h-9 w-7 shrink-0 cursor-pointer items-center justify-center text-muted-foreground"
          onClick={() => setOpen((current) => !current)}
          aria-hidden="true"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </span>
      </div>
      <div id={`contact-details-${project.id}`} hidden={!open} className="px-4 pb-3 pt-1">
      {editing ? (
        <form
          className="space-y-3"
          aria-busy={saveContact.isPending}
          onSubmit={(event) => {
            event.preventDefault();
            if (saveContact.isPending) return;
            const updates: ContactUpdates = {};
            for (const { key } of contactFields) {
              if (draft[key] !== baseline[key]) {
                updates[key] = draft[key].trim() ? draft[key] : null;
              }
            }
            if (Object.keys(updates).length === 0) {
              setEditing(false);
              return;
            }
            saveContact.mutate(updates);
          }}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 md:gap-5">
            {contactFields.map(({ key, label, maxLength, type, testId }, index) => (
              <div key={key} className={`min-w-0 space-y-2${type === "textarea" ? " md:col-span-3" : ""}`}>
                <Label htmlFor={`contact-${project.id}-${key}`}>{label}</Label>
                {type === "textarea" ? (
                <Textarea
                  id={`contact-${project.id}-${key}`}
                  name={key}
                  autoComplete="off"
                  rows={3}
                  value={draft[key]}
                  disabled={saveContact.isPending}
                  onChange={(event) => {
                    setDraft((current) => ({ ...current, [key]: event.target.value }));
                  }}
                  data-testid={`input-${testId}`}
                />
                ) : (
                <Input
                  id={`contact-${project.id}-${key}`}
                  name={key}
                  type={type}
                  inputMode={key === "clientEmail" ? "email" : undefined}
                  autoComplete="off"
                  autoFocus={index === 0}
                  maxLength={maxLength}
                  value={draft[key]}
                  disabled={saveContact.isPending}
                  onChange={(event) => {
                    setDraft((current) => ({ ...current, [key]: event.target.value }));
                  }}
                  data-testid={`input-${testId}`}
                />
                )}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Leave a field blank to clear it.</p>
          {saveContact.isError && (
            <p role="alert" className="text-sm text-destructive" data-testid="error-contact-details">
              Could not save contact details. Your changes are still here. Try saving again.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={saveContact.isPending} data-testid="button-save-contact-details">
              {saveContact.isPending ? "Saving contact details…" : "Save contact details"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saveContact.isPending}
              onClick={() => {
                setEditing(false);
                saveContact.reset();
              }}
              data-testid="button-cancel-contact-details"
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-2">
          <dl className="grid grid-cols-1 gap-2.5 text-sm md:grid-cols-3 md:gap-5">
            {contactFields.map(({ key, label, type, testId }) => {
              const value = project[key];
              const hasValue = Boolean(value?.trim());
              return (
                <div key={key} className={`min-w-0 space-y-0.5${type === "textarea" ? " md:col-span-3" : ""}`}>
                  <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                  <dd className={`break-words text-[15px] leading-[22px]${type === "textarea" ? " whitespace-pre-line" : ""}`} data-testid={`text-${testId}`}>
                    {!hasValue ? (
                      <span className="text-muted-foreground">Not provided</span>
                    ) : key === "clientPhone" || key === "clientEmail" ? (
                      <a className="text-primary underline-offset-4 hover:underline" href={key === "clientPhone" ? justCallHref(value) : "mailto:" + value}>
                        {value}
                      </a>
                    ) : value}
                  </dd>
                </div>
              );
            })}
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="ghost" size="sm" tone="muted" className="-ml-3 gap-2" onClick={beginEditing} data-testid="button-edit-contact-details">
              <EditIcon />
              Edit contact details
            </Button>
            {saved && <p role="status" className="text-xs text-muted-foreground">Contact details saved.</p>}
          </div>
        </div>
      )}
      </div>
    </section>
  );
}
