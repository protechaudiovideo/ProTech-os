// The business record and module audit own the details. This cross-module audit
// records attribution and links, never a second copy of a field report or inquiry.
const referenceField = /^(?:id|(?:job|inquiry|client|customer|project|projectItem|room|issue|review|report|lead|followUp|task|request|changeOrder|order|proposal|quote|visit|item|ticket|property|contact|device|service|handover|decision|opportunity|user|assigneeUser)Id)$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function toolWriteReceipt(name: string, args: Record<string, unknown>, result: unknown) {
  const receipt: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(args)) {
    if (referenceField.test(key) && typeof value === 'string' && uuid.test(value)) receipt[key] = value;
  }
  if (name === 'job_communication_draft' || name === 'change_order_add_item') {
    const draft = name === 'job_communication_draft';
    const kinds = draft ? ['introduction','scheduling','construction','reminder','progress','decision']
      : ['scope','equipment','labor','note'];
    const kind = args.kind ?? (draft ? undefined : 'scope');
    return {
      ...(receipt.jobId ? { jobId:receipt.jobId } : {}),
      ...(typeof kind === 'string' && kinds.includes(kind) ? { kind } : {}),
      ...(draft ? (receipt.requestId ? { requestId:receipt.requestId } : {}) : { hasReview: Boolean(args.review) }),
    };
  }
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string' && uuid.test(result.id)) {
    receipt.resultId = result.id;
  }
  if (name === 'crm_capture_inquiry' && typeof args.channel === 'string'
    && ['website', 'email', 'missed_call', 'text'].includes(args.channel)) receipt.channel = args.channel;
  if (name === 'crm_review_inquiry' && typeof args.decision === 'string'
    && ['attach', 'new_lead', 'project', 'service', 'not_inquiry'].includes(args.decision)) receipt.decision = args.decision;
  if (name === 'consultations_draft') {
    receipt.suppliedTranscript = Boolean(args.transcript);
    receipt.withNotes = Boolean(args.notes);
    receipt.revise = Boolean(args.revise);
  }
  return receipt;
}
