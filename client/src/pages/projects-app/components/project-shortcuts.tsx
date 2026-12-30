import { useState } from "react";
import { Camera, NotebookPen, ClipboardList, Files, FileText, Wifi } from "lucide-react";
import { Link } from "wouter";
import type { ProjectWithStats } from "@shared/schema/projects";
import { useIsPhone } from "@/components/ds/use-phone";
import { Button } from "@/components/ui/button";
import { ChoiceItems } from "@/components/ui/choice-items";
import { peerRow } from "@/components/ui/peer-row";
import { ProjectDocuments } from "./project-documents";
import { ProjectWifiDetails } from "./project-wifi-details";
import { TechnicianChecklist } from "./technician-checklist";

type Props = {
  reports: boolean;
  project: ProjectWithStats;
  canSeePhotos: boolean;
  photoJob: string | null;
  photoUnavailable: string;
  onScope: () => void;
};

export function ProjectShortcuts({ reports, project, canSeePhotos, photoJob, photoUnavailable, onScope }: Props) {
  const phone = useIsPhone();
  const [panel, setPanel] = useState<"checklist" | "documents" | "passwords" | null>(null);
  const close = () => setPanel(null);
  const action = phone
    ? { surface: "caption" as const }
    : { variant: "ghost" as const, size: "sm" as const, inset: "compact" as const };
  const buttons = [
    <Button key="scope" {...action} type="button" onClick={onScope} aria-haspopup="dialog" data-testid="button-toggle-scope">
      <FileText className="text-brand" aria-hidden />Scope
    </Button>,
    ...(reports ? [
      <Button key="reports" {...action} asChild>
        <Link href={`/field-reports?projectId=${encodeURIComponent(project.id)}`} data-testid="link-project-reports">
          <NotebookPen className="text-brand" aria-hidden />Reports
        </Link>
      </Button>,
    ] : []),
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
    <Button key="documents" {...action} type="button" onClick={() => setPanel("documents")} aria-haspopup="dialog"
      data-testid="button-project-documents">
      <Files className="text-brand" aria-hidden />Documents
    </Button>,
    <Button key="passwords" {...action} type="button" onClick={() => setPanel("passwords")} aria-haspopup="dialog"
      aria-expanded={panel === "passwords"} data-testid="button-toggle-wifi-details">
      <Wifi className="text-brand" aria-hidden />Passwords
    </Button>,
  ];

  return (
    <>
      <div role="group" aria-label="Project shortcuts" data-testid="section-job-details"
        className={`pt-choices min-w-0 gap-1 md:max-w-full md:overflow-x-auto ${peerRow(phone ? "fill" : "fit")}`}>
        <ChoiceItems allIndex={-1}>{buttons}</ChoiceItems>
      </div>
      {panel === "checklist" && (
        <TechnicianChecklist projectName={project.name} projectId={project.id} onClose={close}
          photoJobId={canSeePhotos ? photoJob : null} scopeOfWork={project.scopeOfWork} />
      )}
      <ProjectDocuments projectId={project.id} open={panel === "documents"} onClose={close} />
      {panel === "passwords" && <ProjectWifiDetails project={project} onClose={close} />}
    </>
  );
}
