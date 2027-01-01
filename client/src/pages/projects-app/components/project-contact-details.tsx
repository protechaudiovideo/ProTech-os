import { directionsUrl } from '@/lib/directions';
import { LayoutRow } from '@/components/ui/layout-stack';
import { JobLink } from '@/components/job-link';
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { justCallHref } from '@/lib/justcall';
import { EditIcon } from "@/components/ds/edit-icon";
import { useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Mail, MapPin, Phone, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/pages/projects-app/hooks/use-auth";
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
    clientPhone: formatPhone(project.clientPhone),
    clientEmail: project.clientEmail ?? "",
    siteAddress: project.siteAddress ?? "",
  };
}

export function ProjectContactDetails({ project }: { project: ProjectWithStats }) {
  const { canEditProjects: canEdit } = useAuth();
  const name = project.clientName?.trim() || project.displayClientName?.trim() || project.commercialName?.trim();
  const phone = project.clientPhone?.trim();
  const call = justCallHref(phone);
  const email = project.clientEmail?.trim();
  const address = project.siteAddress?.trim().replace(/\s*\n\s*/g, ", ");
  const directions = address ? directionsUrl(address) : undefined;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing && open && document.activeElement === document.body) {
      editButton.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing, open]);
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
    <section className="@container min-w-0 md:min-w-xs" aria-label="Contact details" data-testid="project-contact-details">
      <div className="space-y-1 text-small text-brand">
        <LayoutRow wrap={false}>
          <Button
            type="button"
            surface="cell"
            data-tap="inline"
            className="inline-flex max-w-full items-center gap-1 text-left hover:underline"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            aria-controls={`contact-details-${project.id}`}
            aria-label={name ? `${name} contact details` : "Contact details"}
            title="Contact details"
            data-testid="button-toggle-contact-details"
          >
            <UserRound className="size-icon shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{name || "Contact details"}</span>
            {name && <span className="hidden font-medium @lg:inline">· Contact</span>}
            {open ? <ChevronUp className="size-icon shrink-0" aria-hidden /> : <ChevronDown className="size-icon shrink-0" aria-hidden />}
          </Button>
          <JobLink module="projects" recordId={project.id} projectDetails className="has-[>button:only-child]:shrink-0 gap-1 text-small text-brand" />
          {(call || email) && (
            <div className="ml-auto flex shrink-0 items-center gap-3 text-brand">
              {call && (
                <a href={call} data-tap="inline" aria-label={`Call ${formatPhone(phone)}`} data-testid="link-client-phone">
                  <Phone className="size-icon-tool" aria-hidden />
                </a>
              )}
              {email && (
                <a href={`mailto:${email}`} data-tap="inline" aria-label={`Email ${email}`} data-testid="link-client-email">
                  <Mail className="size-icon-tool" aria-hidden />
                </a>
              )}
            </div>
          )}
        </LayoutRow>
        {address && (
          <a
            href={directions}
            target="_blank"
            rel="noopener noreferrer"
            data-tap="inline"
            className="inline-flex min-w-0 max-w-full items-start gap-1 text-brand hover:underline"
            title="Directions in Google Maps"
            aria-label={`Directions to ${address} in Google Maps`}
            data-testid="text-client-address"
          >
            <MapPin className="size-icon shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{address}</span>
          </a>
        )}
      </div>
      <div id={`contact-details-${project.id}`} hidden={!open} className="mt-2 rounded-surface border border-line bg-surface p-3">
      {editing && canEdit ? (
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
          <div className="grid grid-cols-1 gap-3 @lg:grid-cols-3 @lg:gap-5">
            {contactFields.map(({ key, label, maxLength, type, testId }, index) => (
              <div key={key} className={`min-w-0 space-y-2${type === "textarea" ? " @lg:col-span-3" : ""}`}>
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
                    const value = key === "clientPhone" ? formatPhoneInput(event.target.value) : event.target.value;
                    setDraft((current) => ({ ...current, [key]: value }));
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
          <dl className="grid grid-cols-1 gap-2.5 text-sm @lg:grid-cols-3 @lg:gap-5">
            {contactFields.map(({ key, label, type, testId }) => {
              const value = project[key];
              const hasValue = Boolean(value?.trim());
              return (
                <div key={key} className={`min-w-0 space-y-0.5${type === "textarea" ? " @lg:col-span-3" : ""}`}>
                  <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                  <dd className={`break-words text-[15px] leading-[22px]${type === "textarea" ? " whitespace-pre-line" : ""}`} data-testid={`text-${testId}`}>
                    {!hasValue ? (
                      <span className="text-muted-foreground">Not provided</span>
                    ) : key === "siteAddress" && directions ? (
                      <a className="text-brand hover:underline" href={directions} target="_blank" rel="noopener noreferrer" title="Directions in Google Maps">{value}</a>
                    ) : key === "clientPhone" || key === "clientEmail" ? (
                      <a className="[&[href]]:text-brand [&[href]]:hover:underline" href={key === "clientPhone" ? justCallHref(value) : "mailto:" + value}>
                        {key === "clientPhone" ? formatPhone(value) : value}
                      </a>
                    ) : value}
                  </dd>
                </div>
              );
            })}
          </dl>
          {canEdit && <LayoutRow space="group">
            <Button ref={editButton} type="button" variant="ghost" size="sm" tone="muted" className="-ml-3 gap-2" onClick={beginEditing} data-testid="button-edit-contact-details">
              <EditIcon />
              Edit contact details
            </Button>
            {saved && <p role="status" className="text-xs text-muted-foreground">Contact details saved.</p>}
          </LayoutRow>}
        </div>
      )}
      </div>
    </section>
  );
}
