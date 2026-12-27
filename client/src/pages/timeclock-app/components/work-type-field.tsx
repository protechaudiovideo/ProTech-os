import { ChoiceField } from "@/components/ui/choice-field";
import { WORK_TYPES, type WorkType } from "@shared/timeclock/work-type";

const labels: Record<WorkType, string> = {
  installation: "Installation",
  prewire: "Prewire",
  programming: "Programming",
  troubleshooting: "Troubleshooting",
  addition: "Added work",
  warranty: "Warranty",
  training: "Client training",
  preparation: "Preparation",
};

export function WorkTypeField({ id, value, onChange, inline }: {
  id: string;
  inline?: boolean;
  value: WorkType | null;
  onChange: (type: WorkType | null) => void;
}) {
  return (
    <div className={inline ? "min-w-0 basis-48" : "flex min-w-0 flex-wrap items-center gap-2"}>
      <label htmlFor={id} className={inline ? "sr-only" : "text-control font-medium"}>Work type</label>
      <ChoiceField
        id={id}
        data-testid={id}
        className={inline ? "w-full" : "min-w-0 flex-1 basis-40"}
        density="compact"
        value={value ?? ""}
        onChange={e => onChange(WORK_TYPES.find(type => type === e.target.value) ?? null)}
      >
        <option value="">{inline ? "Work type" : "Optional"}</option>
        {WORK_TYPES.map(type => <option key={type} value={type}>{labels[type]}</option>)}
      </ChoiceField>
    </div>
  );
}
