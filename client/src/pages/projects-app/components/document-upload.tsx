import { X } from "lucide-react";
import { documentDisplayName, documentHint, suggestDocumentName } from "@shared/projects/document-names";
import { Button } from "@/components/ui/button";
import { useIsPhone } from "@/components/ds/use-phone";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { LayoutRow } from "@/components/ui/layout-stack";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const crewCategories = ["Floor Plan", "Other"] as const;
export type UploadCategory = typeof crewCategories[number] | "Vendor Quote" | "Rack Design";
export type PendingFile = {
  file: File;
  category: UploadCategory;
  displayName: string;
  edited?: boolean;
  error?: string;
};

export const destination: Record<UploadCategory, string> = {
  "Floor Plan": "Documents",
  Other: "Documents",
  "Vendor Quote": "Purchasing",
  "Rack Design": "Rack Builder",
};

export function pendingFile(file: File, fallback: UploadCategory, choices: UploadCategory[]): PendingFile {
  const hint = documentHint(file.name);
  const category = choices.find(c => c === hint) ?? fallback;
  return { file, category, displayName: suggestDocumentName(file.name, category) };
}

export function filingIssue(row: PendingFile, choices: UploadCategory[]) {
  for (const hint of [documentHint(row.file.name), documentHint(row.displayName)]) {
    if (hint === "Manual") return "Add this manual in Product manuals and link it to the equipment.";
    if (hint === "Report Source") return "Copy the visit text into Reports. Keep the original private.";
    if (hint === "Vendor Quote" && row.category !== hint)
      return choices.includes(hint) ? "Choose Vendor Quote to keep pricing private." : "Ask an administrator to file this quote in Purchasing.";
    if (hint === "Rack Design" && row.category !== hint && row.category !== "Vendor Quote")
      return choices.includes(hint) ? "Choose Rack Design to file this in Rack Builder." : "Ask a Rack Builder user to file this design.";
  }
  if (!choices.includes(row.category)) return "Choose an available category.";
  if (!documentDisplayName(row.file.name, row.category, row.displayName))
    return row.category === "Vendor Quote" ? "Include the system name and the word ‘quote’." : "Use a descriptive name and keep the file type.";
}

export function CategoryPicker({ choices, value, onChange, disabled, label }: {
  choices: UploadCategory[];
  value: UploadCategory;
  onChange: (category: UploadCategory) => void;
  disabled: boolean;
  label?: string;
}) {
  return (
    <Select value={value} onValueChange={v => onChange(v as UploadCategory)} disabled={disabled}>
      <SelectTrigger density="compact" inset="compact" className="w-auto" aria-label={label || "Document category"}><SelectValue /></SelectTrigger>
      <SelectContent>{choices.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
    </Select>
  );
}

export function PendingDocument({ row, choices, disabled, update, remove }: {
  row: PendingFile;
  choices: UploadCategory[];
  disabled: boolean;
  update: (row: PendingFile) => void;
  remove: () => void;
}) {
  const phone = useIsPhone();
  const issue = filingIssue(row, choices) || row.error;
  const { category, file, displayName } = row;
  const nameProps = {
    "aria-label": `Display name for ${file.name}`, placeholder: "System and document type", value: displayName, maxLength: 240, disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      update({ ...row, displayName: event.target.value.replace(/[\r\n]+/g, " "), edited: true, error: undefined }),
  };
  return (
    <div className="min-w-0 space-y-1">
      <LayoutRow wrap={false} space="tight">
        <span className="text-control font-semibold">File name</span>
        <span title={file.name} className="min-w-0 flex-1 truncate text-small text-ink-muted">{file.name}</span>
        <Button variant="ghost" size="sm" iconOnly="always" type="button" aria-label={`Remove ${file.name}`} disabled={disabled} onClick={remove}><X /></Button>
      </LayoutRow>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
        {phone ? <Textarea {...nameProps} rows={2} /> : <Input {...nameProps} />}
        <LayoutRow space="tight" className="sm:shrink-0">
          <CategoryPicker label={`Category for ${file.name}`} choices={choices} value={category} disabled={disabled}
            onChange={value => update({ ...row, category: value, displayName: row.edited ? displayName : suggestDocumentName(file.name, value), error: undefined })} />
          {!issue && <span className="text-small text-ink-muted" role="status">→ {destination[category]}</span>}
        </LayoutRow>
      </div>
      {issue && <p role="alert" className="break-words text-small text-danger">{issue}</p>}
    </div>
  );
}
