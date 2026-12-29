import { SearchField } from '@/components/ui/search-field';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { PageHeader } from '@/components/page-chrome';
// Auto SMS Templates (protech-auto-sms `client/src/pages/templates.tsx`), unchanged except that New / Edit / Delete need
// Auto SMS "edit" access.
import { LoadError } from '@/components/load-error';
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FieldStack } from "@/components/ui/field-stack";
import { DisclosureSummary } from "@/components/ui/disclosure";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Plus,
  Trash2,
  Eye,
  MessageSquareText,
} from "lucide-react";
import { EditIcon } from "@/components/ds/edit-icon";
import { apiRequest, queryClient } from "./lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { SmsTemplate as Template } from "@shared/schema";
import { useSmsAccess } from "./lib/access";

const eventLabels: Record<string, string> = {
  consultation: "Consultation",
  meeting: "Meeting",
  project: "Project",
  service_call: "Service Call",
  unknown: "Any Type",
};

const TEMPLATE_TAGS = [
  { tag: "{first_name}", desc: "Client first name" },
  { tag: "{last_name}", desc: "Client last name" },
  { tag: "{full_name}", desc: "Client full name" },
  { tag: "{event_type}", desc: "Event type" },
  { tag: "{date}", desc: "Event date" },
  { tag: "{time}", desc: "Event time" },
  { tag: "{time_window}", desc: "30-min time window" },
  { tag: "{datetime}", desc: "Date and time" },
  { tag: "{timezone}", desc: "Timezone" },
  { tag: "{company_name}", desc: "Company name" },
  { tag: "{sender_name}", desc: "Sender name" },
  { tag: "{location}", desc: "Event location" },
  { tag: "{address}", desc: "Address" },
  { tag: "{notes}", desc: "Event notes" },
];

const SAMPLE_DATA: Record<string, string> = {
  "{first_name}": "John",
  "{last_name}": "Smith",
  "{full_name}": "John Smith",
  "{event_type}": "Consultation",
  "{date}": "Tue Feb 18",
  "{time}": "2:30 PM",
  "{time_window}": "2:30 PM - 3:00 PM",
  "{datetime}": "Tue Feb 18 at 2:30 PM",
  "{timezone}": "EST",
  "{company_name}": "ProTech Audio & Video",
  "{sender_name}": "Ben",
  "{location}": "123 Main St",
  "{address}": "123 Main St, Philadelphia, PA",
  "{notes}": "Please have the area cleared",
};

function renderPreview(body: string): string {
  let rendered = body;
  for (const [tag, value] of Object.entries(SAMPLE_DATA)) {
    rendered = rendered.replaceAll(tag, value);
  }
  return rendered;
}

function TemplateForm({
  template,
  onClose,
}: {
  template?: Template;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(template?.name || "");
  const [eventType, setEventType] = useState(template?.eventType || "consultation");
  const [tagQuery, setTagQuery] = useState("");
  const [body, setBody] = useState(template?.body || "");
  const [isActive, setIsActive] = useState(template?.isActive ?? true);
  const [isReplyTemplate, setIsReplyTemplate] = useState(template?.isReplyTemplate || false);
  const [replyType, setReplyType] = useState(template?.replyType || "");
  const [priority, setPriority] = useState(template?.priority || 0);
  const [showPreview, setShowPreview] = useState(false);

  const matches = TEMPLATE_TAGS.filter(t => (t.tag + " " + t.desc).toLowerCase().includes(tagQuery.trim().toLowerCase()));
  const charCount = body.length;
  const smsCount = Math.ceil(charCount / 160) || 1;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const data: any = { name, eventType, body, isActive, isReplyTemplate, priority };
      if (isReplyTemplate && replyType) data.replyType = replyType;
      if (template) {
        return apiRequest("PATCH", `/api/autosms/templates/${template.id}`, data);
      }
      return apiRequest("POST", "/api/autosms/templates", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/templates"] });
      toast({ title: template ? "Template updated" : "Template created" });
      onClose();
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const insertTag = (tag: string) => {
    setBody((prev) => prev + tag);
  };

  return (
    <LayoutStack>
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldStack>
          <Label htmlFor="sms-template-name">Template Name</Label>
          <Input id="sms-template-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Consultation Reminder"
            data-testid="input-template-name"
          />
        </FieldStack>
        <FieldStack>
          <Label htmlFor="sms-event-type">Event Type</Label>
          <Select value={eventType} onValueChange={(value) => setEventType(value as typeof eventType)}>
            <SelectTrigger id="sms-event-type" data-testid="select-event-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(eventLabels).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldStack>
      </div>

      <FieldStack>
        <LayoutRow className="justify-between">
          <Label htmlFor="sms-body">Message Body</Label>
          <span className="text-xs text-muted-foreground">
            {charCount} chars / {smsCount} SMS
          </span>
        </LayoutRow>
        <Textarea id="sms-body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={5}
          placeholder="Hi {first_name}, this is {sender_name} from {company_name}..."
          data-testid="input-template-body"
        />
      </FieldStack>

      <FieldStack>
        <Label htmlFor="sms-tags">Insert a tag</Label>
        <SearchField label="Search tags" id="sms-tags" value={tagQuery} onChange={e => setTagQuery(e.target.value)} placeholder="Search tags" />
        {/* Three complete compact rows plus two gaps. On touch the shared button minimum is 34px. */}
        <LayoutRow
          role="group"
          aria-label="Message tags"
          space="tight" className="max-h-26 snap-y snap-mandatory overflow-y-auto touch:max-h-[calc(3*max(34px,var(--control-leading))+0.5rem)]"
        >
          {!matches.length && <p role="status" className="text-small text-ink-muted">No matching tags.</p>}
          {matches.map((t) => (
            <Button
              key={t.tag}
              variant="outline"
              size="sm"
              className="snap-start focus-visible:-outline-offset-2!"
              onClick={() => insertTag(t.tag)}
              data-testid={`button-tag-${t.tag}`}
            >
              {t.tag}
            </Button>
          ))}
        </LayoutRow>
      </FieldStack>

      <LayoutRow space="section">
        <LayoutRow wrap={false}>
          <Switch id="sms-template-active" checked={isActive} onCheckedChange={setIsActive} data-testid="switch-active" />
          <Label htmlFor="sms-template-active">Active</Label>
        </LayoutRow>
        <LayoutRow wrap={false}>
          <Switch id="sms-template-reply" checked={isReplyTemplate} onCheckedChange={setIsReplyTemplate} data-testid="switch-reply-template" />
          <Label htmlFor="sms-template-reply">Reply Template</Label>
        </LayoutRow>
      </LayoutRow>

      {isReplyTemplate && (
        <FieldStack>
          <Label htmlFor="sms-reply-type">Reply Type</Label>
          <Select value={replyType} onValueChange={setReplyType}>
            <SelectTrigger id="sms-reply-type" data-testid="select-reply-type">
              <SelectValue placeholder="Select reply type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="yes">YES (Confirmation)</SelectItem>
              <SelectItem value="no">NO (Reschedule)</SelectItem>
              <SelectItem value="stop">STOP (Opt-out)</SelectItem>
              <SelectItem value="unknown">Unknown Reply</SelectItem>
            </SelectContent>
          </Select>
        </FieldStack>
      )}

      <FieldStack>
        <Label htmlFor="sms-priority">Priority (higher = preferred)</Label>
        <Input id="sms-priority"
          type="number"
          value={priority}
          onChange={(e) => setPriority(parseInt(e.target.value) || 0)}
          data-testid="input-priority"
        />
      </FieldStack>

      {showPreview ? (
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          <div className="px-4 py-3">
            <LayoutRow className="justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground">Preview (sample data)</p>
              <Button variant="ghost" size="sm" onClick={() => setShowPreview(false)}>
                Hide
              </Button>
            </LayoutRow>
            <div className="bg-muted rounded-md p-3">
              <p className="text-sm whitespace-pre-wrap" data-testid="text-preview">{renderPreview(body)}</p>
            </div>
            <p className="text-xs text-muted-foreground mt-2">{renderPreview(body).length} characters</p>
          </div>
        </div>
      ) : (
        <Button className="self-start" variant="outline" onClick={() => setShowPreview(true)} data-testid="button-preview">
          <Eye className="w-4 h-4 mr-2" />
          Preview with Sample Data
        </Button>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending || !name || !body}
          data-testid="button-save-template"
        >
          {saveMutation.isPending ? "Saving..." : template ? "Update" : "Create"}
        </Button>
      </DialogFooter>
    </LayoutStack>
  );
}

export default function Templates() {
  const { toast } = useToast();
  const { canEdit } = useSmsAccess();
  const [editingTemplate, setEditingTemplate] = useState<Template | undefined>();
  const [isOpen, setIsOpen] = useState(false);

  const { data: templates = [], isLoading, error, refetch } = useQuery<Template[]>({
    queryKey: ["/api/autosms/templates"],
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/autosms/templates/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/autosms/templates"] });
      toast({ title: "Template deleted" });
    },
  });

  const regularTemplates = templates.filter((t) => !t.isReplyTemplate);
  const replyTemplates = templates.filter((t) => t.isReplyTemplate);

  const openEdit = (template: Template) => {
    setEditingTemplate(template);
    setIsOpen(true);
  };

  const openNew = () => {
    setEditingTemplate(undefined);
    setIsOpen(true);
  };

  const handleClose = () => {
    setIsOpen(false);
    setEditingTemplate(undefined);
  };

  return (
    <LayoutStack space="section" className="p-4 sm:p-6">
      <PageHeader title="Templates" testId="text-templates-title"
        actions={canEdit && <Dialog open={isOpen} onOpenChange={setIsOpen}>
          <DialogTrigger asChild>
            <Button size="sm" aria-label="New template" onClick={openNew} data-testid="button-new-template">
              <Plus className="w-4 h-4 mr-2" />
              <span>New<span className="hidden md:inline"> template</span></span>
            </Button>
          </DialogTrigger>
          <DialogContent viewport="dynamic" className="max-w-2xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editingTemplate ? "Edit Template" : "New Template"}</DialogTitle>
            </DialogHeader>
            <TemplateForm template={editingTemplate} onClose={handleClose} />
          </DialogContent>
        </Dialog>}
      />

      {error ? <LoadError label="message templates" error={error} retry={() => void refetch()} /> : isLoading ? (
        <LayoutStack space="section">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </LayoutStack>
      ) : (
        [
          { title: "Confirmation Templates", items: regularTemplates },
          { title: "Reply Templates", items: replyTemplates },
        ].map(({ title, items }) => items.length > 0 ? (
          <LayoutStack key={title} space="related">
            <h2 className="text-heading">{title}</h2>
            {items.map((template) => (
              <LayoutRow key={template.id} wrap={false} space="group"
                className="items-start justify-between rounded-surface bg-surface px-4 py-3 ring-1 ring-line/70">
                <LayoutStack space="tight" className="flex-1">
                  <LayoutRow space="tight">
                    <h3 className="text-row [overflow-wrap:anywhere]" data-testid={`text-template-name-${template.id}`}>
                      {canEdit
                        ? <Button type="button" variant="link" size="inline" className="text-left" onClick={() => openEdit(template)}>{template.name}</Button>
                        : template.name}
                    </h3>
                    <Badge variant="outline" className="capitalize">{template.isReplyTemplate ? "Reply: " + template.replyType : (eventLabels[template.eventType] ?? template.eventType.replaceAll("_", " "))}</Badge>
                    {!template.isActive && <Badge variant="secondary">Inactive</Badge>}
                  </LayoutRow>
                  <p className="line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{template.body}</p>
                  {!template.isReplyTemplate && (
                    <p className="text-xs text-muted-foreground">{template.body.length} chars / {Math.ceil(template.body.length / 160)} SMS</p>
                  )}
                </LayoutStack>
                {canEdit && <div className="flex shrink-0 flex-col gap-1 md:flex-row">
                  <Button variant="outline" size="sm" onClick={() => openEdit(template)} data-testid={`button-edit-template-${template.id}`}>
                    <EditIcon /> Edit
                  </Button>
                  <details>
                    <DisclosureSummary data-testid="template-actions" className="py-2" aria-label={"Actions for " + template.name}>Actions</DisclosureSummary>
                    <Button variant="ghost" size="sm" tone="destructive" onClick={() => deleteMutation.mutate(template.id)} data-testid={`button-delete-template-${template.id}`}>
                      <Trash2 /> Delete
                    </Button>
                  </details>
                </div>}
              </LayoutRow>
            ))}
          </LayoutStack>
        ) : null)
      )}
      {!error && !isLoading && !templates.length && (
        <EmptyState density="compact" titleAs="h2" title="No templates yet" icon={MessageSquareText}
          description={canEdit ? "Create a template for an event reminder or reply." : "Saved templates appear here."} />
      )}
    </LayoutStack>
  );
}
