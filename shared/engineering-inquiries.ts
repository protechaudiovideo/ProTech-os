export const supplierTopics = {
  audio:
    'Can Control4 select, browse and stream a centralized source to the remote amplifier over the network, in sync with other zones, without a separate audio cable? Please distinguish this from local phone streaming and specify EQ controls.',
  mount:
    'Which VESA patterns, mounting hardware, load limits, spacers and cable clearances apply? Please confirm the supported display and mount combinations.',
  lock: 'Which door thickness, bore, backset, edge preparation and handing are supported? Which adapters or additional parts are required?',
  driver:
    'Which driver, controller versions, firmware and licenses are required for two-way control? Which functions are unavailable through the driver?',
  power: 'What power source, voltage, current, PoE class and startup power budget does each device require?',
  signal:
    'Which signal formats, resolutions, cable lengths, transport options and HDCP versions are supported end to end?',
  compatibility:
    'Can the listed equipment work together as specified by your integration guide? Please identify supported combinations, required accessories, firmware and known limitations.',
};
export type SupplierTopic = keyof typeof supplierTopics;
export type InquiryState = 'draft' | 'sending' | 'uncertain' | 'failed' | 'sent' | 'reply' | 'closed';

export interface InquiryDraft {
  revision: string;
  topic: SupplierTopic;
  to: string;
  from: string;
  replyTo: string;
  subject: string;
  body: string;
  models: string[];
  links: string[];
  followup: boolean;
  days: number;
}
export type InquiryEvent =
  | { kind: 'approved'; at: string; userId: string; message: InquiryDraft; watch: boolean }
  | { kind: 'sent' | 'failed' | 'uncertain'; at: string; providerId?: string }
  | {
      kind: 'reply' | 'document';
      at: string;
      from: string;
      excerpt: string;
      url?: string;
      models: string;
      mailId?: string;
    }
  | { kind: 'closed'; at: string; reason: 'testing' | 'alternate' | 'reviewed' | 'cancelled' };

export interface SupplierInquiry {
  id: string;
  quoteId: string;
  findingId: string;
  state: InquiryState;
  version: number;
  draft: InquiryDraft;
  dueAt: string | null;
  watching: boolean;
  pollError: boolean;
  events: InquiryEvent[];
}
export interface InquiryQueueData {
  owner: boolean;
  threads: SupplierInquiry[];
}
