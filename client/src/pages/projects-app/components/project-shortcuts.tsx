import { useEffect, useState } from "react";
import { Camera, MessageSquareText, NotebookPen, ClipboardList, Files, FileText, FileSignature, Wifi } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import type { ProjectWithStats } from "@shared/schema/projects";
import { useIsPhone } from "@/components/ds/use-phone";
import { Button } from "@/components/ui/button";
import { ChoiceItems } from "@/components/ui/choice-items";
import { peerRow } from "@/components/ui/peer-row";
import { ProjectPdfPreview } from "./project-pdf-preview";
import { ProjectDocuments } from "./project-documents";
import { ProjectWifiDetails } from "./project-wifi-details";
import { TechnicianChecklist } from "./technician-checklist";
import { ProjectNotes } from "../notes";

type Props = {
  isAdmin: boolean;
  reports: boolean;
  project: ProjectWithStats;
  canSeePhotos: boolean;
  photoJob: string | null;
  photoUnavailable: string;
  onScope: () => void;
};

export function ProjectShortcuts({ isAdmin, reports, project, canSeePhotos, photoJob, photoUnavailable, onScope }: Props) {
  const phone = useIsPhone();
  const [panel, setPanel] = useState<"notes" | "checklist" | "documents" | "proposal" | "passwords" | null>(null);
  const [path, navigate] = useLocation();
  const query = useSearch();
  const fromPhoto = new URLSearchParams(query).get("notes") === "1";
  useEffect(() => {
    if (fromPhoto) setPanel("notes");
  }, [fromPhoto]);
  const close = () => {
    setPanel(null);
    if (fromPhoto) {
      const search = new URLSearchParams(query);
      search.delete("notes");
      navigate(path + (search.size ? "?" + search : ""), { replace: true });
    }
  };
  const action = phone
    ? { surface: "caption" as const }
    : { variant: "ghost" as const, size: "sm" as const, inset: "compact" as const };
  const buttons = [
    <Button key="scope" {...action} type="button" onClick={onScope} aria-haspopup="dialog" data-testid="button-toggle-scope">
      <FileText className="text-brand" aria-hidden />Scope
    </Button>,
    <Button key="notes" {...action} type="button" onClick={() => setPanel("notes")} aria-haspopup="dialog"
      data-testid="button-project-notes">
      <MessageSquareText className="text-brand" aria-hidden />Notes
    </Button>,
    ...(canSeePhotos ? [
      photoJob ? (
        <Button key="photos" {...action} asChild>
          <Link href={`~/photos/job-${encodeURIComponent(photoJob)}`} data-testid="link-project-photos">
            <Camera className="text-brand" aria-hidden />Photos
          </Link>
        </Button>
      ) : (
        <Button key="photos" {...action} type="button" disabled title={photoUnavailable} data-testid="project-photos-unavailable">
          <Camera className="text-brand" aria-hidden />Photos<span className="sr-only"> {photoUnavailable}</span>
        </Button>
      ),
    ] : []),
    <Button key="checklist" {...action} type="button" onClick={() => setPanel("checklist")} aria-haspopup="dialog"
      data-testid="button-toggle-technician-checklist">
      <ClipboardList className="text-brand" aria-hidden />Checklist
    </Button>,
    ...(reports ? [
      <Button key="reports" {...action} asChild>
        <Link href={`/field-reports?projectId=${encodeURIComponent(project.id)}`} data-testid="link-project-reports">
          <NotebookPen className="text-brand" aria-hidden />Reports
        </Link>
      </Button>,
    ] : []),
    <Button key="documents" {...action} type="button" onClick={() => setPanel("documents")} aria-haspopup="dialog"
      data-testid="button-project-documents">
      <Files className="text-brand" aria-hidden />Documents
    </Button>,
    ...(isAdmin ? [
      <Button key="proposal" {...action} asChild>
        {project.originalProposalDocumentId ? (
          <a href={`/api/projects/project-documents/${encodeURIComponent(project.originalProposalDocumentId)}/file`}
            data-testid="link-project-proposal" title="Open original proposal" aria-haspopup="dialog"
            onClick={event => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              setPanel("proposal");
            }}>
            <FileSignature className="text-brand" aria-hidden />Proposal
          </a>
        ) : (
          <Link href={photoJob ? `~/projects/${photoJob}?tab=proposals` : `~/crm/job-links`} data-testid="link-project-proposal" title={photoJob ? "Open this job’s proposals" : "Review the missing job link"}>
            <FileSignature className="text-brand" aria-hidden />Proposals
          </Link>
        )}
      </Button>,
    ] : []),
    <Button key="passwords" {...action} type="button" onClick={() => setPanel("passwords")} aria-haspopup="dialog"
      aria-expanded={panel === "passwords"} data-testid="button-toggle-wifi-details">
      <Wifi className="text-brand" aria-hidden />Passwords
    </Button>,
  ];

  return (
    <>
      <div role="group" aria-label="Project shortcuts" data-testid="section-job-details"
        className="min-w-0 max-w-full max-md:w-full md:overflow-x-auto">
        <div className={`pt-choices min-w-0 gap-1 ${peerRow(phone ? "fill" : "fit")}`}>
          <ChoiceItems allIndex={-1}>{buttons}</ChoiceItems>
        </div>
      </div>
      {panel === "notes" && (
        <ProjectNotes projectId={project.id} projectName={project.name} jobId={photoJob} onClose={close} />
      )}
      {panel === "checklist" && (
        <TechnicianChecklist projectName={project.name} projectId={project.id} onClose={close}
          photoJobId={canSeePhotos ? photoJob : null} scopeOfWork={project.scopeOfWork} />
      )}
      {isAdmin && project.originalProposalDocumentId && (
        <ProjectPdfPreview document={panel === "proposal"
          ? { id: project.originalProposalDocumentId, fileName: "Original proposal" } : null} onClose={close} />
      )}
      <ProjectDocuments projectId={project.id} open={panel === "documents"} onClose={close} />
      {panel === "passwords" && <ProjectWifiDetails isAdmin={isAdmin} project={project} onClose={close} />}
    </>
  );
}
