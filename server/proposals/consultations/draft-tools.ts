// The drafter's tools (CNS-040..CNS-049). Claude builds the draft only through these: each call is validated on the
// server, lines must use a product id that search_catalog returned and that has a price, quantities and rooms are
// the drafter's reading of the call (the prompt says: only what was said; otherwise an open question), and nothing
// here can touch anything but this one draft. The draft is kept in memory during the run and saved in one step at
// the end, so a run that fails half-way leaves no half-built proposal.
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import type { BusinessRules } from '@shared/business-rules';
import type { DraftLabor, DraftLine, DraftPlan } from '@shared/schema/consultations';
import { CREW_LABELS } from '@shared/proposals/pricing-rules';
import type { Db } from '../../db';
import { draftProduct, searchDraftCatalog, type CatalogHit } from './catalog';

export class ToolRejected extends Error {}

export interface DraftCustomerView {
  chosen: boolean;
  name: string | null;
  address: string | null;
  priorJobs: Array<{ name: string; stage: string | null; year: number | null }>;
  priorProposals: Array<{ title: string; status: string }>;
  suggestions: Array<{ name: string; why: string }>;
}

export interface DraftToolDeps {
  db: Db;
  rules: BusinessRules;
  customer: () => Promise<DraftCustomerView>;
}

const LIMIT_LINES = 200;
const LIMIT_LABOR = 60;
const LIMIT_QUESTIONS = 40;
const LIMIT_ROOMS = 60;

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const usd = (c: number | null) => (c === null ? null : Math.round(c) / 100);
const cleanRoom = (r: string) => r.replace(/\s+/g, ' ').trim().slice(0, 100);
const sameRoom = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class DraftState {
  title = '';
  summary = '';
  scope = '';
  assumptions: string[] = [];
  rooms: string[] = [];
  lines: DraftLine[] = [];
  labor: DraftLabor[] = [];
  openQuestions: string[] = [];
  finished = false;
  private seq = 0;
  /** Products search_catalog showed in this run: add_line accepts only these (the model must search first). */
  readonly seen = new Map<string, CatalogHit>();

  constructor(private readonly deps: DraftToolDeps, title: string) {
    this.title = title.slice(0, 180);
  }

  private nextKey(prefix: string) {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }

  private room(name: string): string {
    const r = cleanRoom(name);
    if (!r) throw new ToolRejected('Give the room or area (for example "Living room" or "Rack room"). If the call did not say, use "To confirm" and add an open question.');
    const existing = this.rooms.find((x) => sameRoom(x, r));
    if (existing) return existing;
    if (this.rooms.length >= LIMIT_ROOMS) throw new ToolRejected(`A draft can have at most ${LIMIT_ROOMS} rooms.`);
    this.rooms.push(r);
    return r;
  }

  totals() {
    const equipment = this.lines.reduce((t, l) => t + l.quantity * l.priceCents, 0);
    const hours = this.lines.reduce((t, l) => t + l.quantity * l.laborHoursPerUnit, 0) + this.labor.reduce((t, l) => t + l.hours, 0);
    return { lines: this.lines.length, laborItems: this.labor.length, equipmentDollars: usd(equipment), laborHours: round(hours, 2), openQuestions: this.openQuestions.length };
  }

  plan(): DraftPlan {
    return {
      title: this.title, summary: this.summary, scope: this.scope, assumptions: this.assumptions, rooms: this.rooms,
      lines: this.lines, labor: this.labor, openQuestions: this.openQuestions, finished: this.finished,
    };
  }

  async searchCatalog(a: { query: string; category: string | null; limit: number | null }) {
    const hits = await searchDraftCatalog(this.deps.db, this.deps.rules, a);
    for (const h of hits) this.seen.set(h.productId, h);
    return {
      results: hits.map((h) => ({
        productId: h.productId, name: h.name, manufacturer: h.manufacturer, model: h.model, category: h.category,
        sellPrice: usd(h.sellPriceCents), msrp: usd(h.msrpCents), canAdd: h.sellPriceCents !== null,
        laborHoursPerUnit: h.laborHoursPerUnit, discontinued: h.discontinued || undefined, rack: h.rack ?? undefined,
        description: h.description || undefined,
      })),
      note: hits.length ? 'Prices are per unit in dollars, already following the pricing rules. canAdd=false means the product has no price yet: do not add it; add an open question instead.' : 'Nothing matched. Try fewer or different words (brand, model, or a plain name like "in-ceiling speaker"). Never invent a product.',
    };
  }

  pricingRules() {
    const r = this.deps.rules;
    const pp = r.proposalPricing;
    return {
      laborRates: {
        [CREW_LABELS.standard]: usd(r.laborRates.standardCents),
        [CREW_LABELS.with_alman]: usd(r.laborRates.withAlmanCents),
        changeOrderPerTechnicianHour: usd(r.laborRates.changeOrderTechnicianCents),
        changeOrderTechnicianCap: r.laborRates.changeOrderTechnicianCap,
        note: 'ProTech OS sets installation rates. For new change orders record elapsed hours and actual technician count separately. Bill at most two technicians. Ask if the count is unknown.',
      },
      addedAutomatically: [
        `${pp.pmLabel}: ${pp.pmPercent}% of equipment + labor`,
        `${pp.mobilizationLabel}: ${pp.mobilizationPercent}% of labor`,
        `${pp.unifiBrands.join(' / ')} equipment at cost + ${pp.unifiMarkupPercent}% (search results already show this price)`,
        'One recommended service plan by job size, higher plans as options',
        `Payment terms: ${r.paymentTerms.standard.name}`,
        `Valid at least ${pp.minValidityDays} days`,
      ],
      servicePlans: pp.servicePlans.map((p) => ({ name: p.name, monthly: usd(p.monthlyCents) })),
      extraPartsLabel: pp.extraPartsLabel,
    };
  }

  async customer() {
    return this.deps.customer();
  }

  addRoom(a: { name: string }) {
    const r = this.room(a.name);
    return { room: r, rooms: this.rooms };
  }

  async addLine(a: { productId: string; quantity: number; room: string; system: string | null; note: string | null; laborHoursPerUnit: number | null }) {
    let hit = this.seen.get(a.productId);
    if (!hit) {
      const exists = await draftProduct(this.deps.db, this.deps.rules, a.productId);
      if (!exists) throw new ToolRejected(`There is no product with id ${a.productId}. Use search_catalog and copy a productId from its results. Never make up an id.`);
      throw new ToolRejected(`Search for this product with search_catalog first (ids are accepted only from this run's search results).`);
    }
    // Re-read so a price changed meanwhile is never trusted from memory.
    hit = (await draftProduct(this.deps.db, this.deps.rules, a.productId)) ?? hit;
    if (hit.sellPriceCents === null) throw new ToolRejected(`${hit.name} has no price in the catalog, so it cannot be added. Add an open question (for example "Price needed for ${hit.name}") or pick a priced product.`);
    if (!(a.quantity > 0) || a.quantity > 999) throw new ToolRejected('Quantity must be more than 0 and at most 999. Use the quantity said in the call; if none was said, add an open question.');
    if (a.laborHoursPerUnit !== null && (a.laborHoursPerUnit < 0 || a.laborHoursPerUnit > 100)) throw new ToolRejected('Labor hours per unit must be between 0 and 100.');
    const room = this.room(a.room);
    const qty = round(a.quantity, 2);
    const hours = round(a.laborHoursPerUnit ?? hit.laborHoursPerUnit, 2);
    const note = (a.note ?? '').trim().slice(0, 500);
    // One line per product per room (Brandon's rule 4): add to the existing line.
    const same = this.lines.find((l) => l.productId === hit.productId && sameRoom(l.room, room));
    if (same) {
      same.quantity = round(same.quantity + qty, 2);
      if (note && !same.note.includes(note)) same.note = `${same.note}${same.note ? ' ' : ''}${note}`.slice(0, 1000);
      if (a.laborHoursPerUnit !== null) same.laborHoursPerUnit = hours;
      return { lineKey: same.key, merged: true, message: `Added ${qty} to the existing ${hit.name} line in ${room} (now ${same.quantity}).`, totals: this.totals() };
    }
    if (this.lines.length >= LIMIT_LINES) throw new ToolRejected(`A draft can have at most ${LIMIT_LINES} lines.`);
    const line: DraftLine = {
      key: this.nextKey('L'), source: hit.source, productId: hit.productId, name: hit.name, manufacturer: hit.manufacturer, model: hit.model,
      sku: hit.sku, category: hit.category, quantity: qty, room, system: (a.system ?? '').trim().slice(0, 100), note,
      priceCents: hit.sellPriceCents, costCents: hit.costCents, msrpCents: hit.msrpCents, laborHoursPerUnit: hours, taxable: hit.taxable, imageUrl: hit.imageUrl,
    };
    this.lines.push(line);
    return { lineKey: line.key, merged: false, unitPrice: usd(line.priceCents), totals: this.totals() };
  }

  changeLine(a: { lineKey: string; quantity: number | null; room: string | null; note: string | null; remove: boolean }) {
    const i = this.lines.findIndex((l) => l.key === a.lineKey);
    if (i < 0) throw new ToolRejected(`There is no line ${a.lineKey} in this draft.`);
    if (a.remove) {
      const [gone] = this.lines.splice(i, 1);
      return { removed: gone!.key, totals: this.totals() };
    }
    const l = this.lines[i]!;
    if (a.quantity !== null) {
      if (!(a.quantity > 0) || a.quantity > 999) throw new ToolRejected('Quantity must be more than 0 and at most 999.');
      l.quantity = round(a.quantity, 2);
    }
    if (a.room !== null) l.room = this.room(a.room);
    if (a.note !== null) l.note = a.note.trim().slice(0, 1000);
    return { lineKey: l.key, quantity: l.quantity, room: l.room, totals: this.totals() };
  }

  addLabor(a: { description: string; hours: number; room: string | null; note: string | null }) {
    const description = a.description.replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!description) throw new ToolRejected('Describe the labor (for example "Control4 programming").');
    if (!(a.hours > 0) || a.hours > 500) throw new ToolRejected('Hours must be more than 0 and at most 500.');
    if (this.labor.length >= LIMIT_LABOR) throw new ToolRejected(`A draft can have at most ${LIMIT_LABOR} labor items.`);
    const item: DraftLabor = { key: this.nextKey('W'), description, hours: round(a.hours, 2), room: a.room ? this.room(a.room) : '', note: (a.note ?? '').trim().slice(0, 500) };
    this.labor.push(item);
    return { laborKey: item.key, totals: this.totals() };
  }

  setScopeNotes(a: { title: string | null; summary: string | null; scope: string | null; assumptions: string[] | null }) {
    if (a.title !== null && a.title.trim()) this.title = a.title.trim().slice(0, 180);
    if (a.summary !== null) this.summary = a.summary.trim().slice(0, 3000);
    if (a.scope !== null) this.scope = a.scope.trim().slice(0, 10_000);
    if (a.assumptions !== null) this.assumptions = a.assumptions.map((s) => s.trim().slice(0, 500)).filter(Boolean).slice(0, 30);
    return { saved: true };
  }

  addOpenQuestion(a: { question: string }) {
    const q = a.question.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!q) throw new ToolRejected('Write the question.');
    if (this.openQuestions.some((x) => x.toLowerCase() === q.toLowerCase())) return { duplicate: true, openQuestions: this.openQuestions.length };
    if (this.openQuestions.length >= LIMIT_QUESTIONS) throw new ToolRejected(`At most ${LIMIT_QUESTIONS} open questions.`);
    this.openQuestions.push(q);
    return { openQuestions: this.openQuestions.length };
  }

  finish(a: { summary: string }) {
    if (!this.lines.length && !this.labor.length && !this.openQuestions.length) {
      throw new ToolRejected('The draft is empty. Add the equipment and labor that were discussed, or open questions explaining what is missing, then finish.');
    }
    if (a.summary.trim() && !this.summary) this.summary = a.summary.trim().slice(0, 3000);
    this.finished = true;
    return { finished: true, totals: this.totals() };
  }
}

// ---------- Tool definitions (strict JSON schemas) and validators ----------

const S = { type: 'string' } as const;
const nullable = (t: object) => ({ anyOf: [t, { type: 'null' }] });
const obj = (properties: Record<string, object>) => ({ type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false });

const nstr = z.string().nullable();
export const TOOL_INPUTS = {
  search_catalog: z.object({ query: z.string().min(1).max(200), category: nstr, limit: z.number().int().min(1).max(25).nullable() }).strict(),
  get_pricing_rules: z.object({}).strict(),
  get_customer: z.object({}).strict(),
  add_room: z.object({ name: z.string().min(1).max(100) }).strict(),
  add_line: z.object({ productId: z.string().min(1).max(100), quantity: z.number(), room: z.string().max(100), system: nstr, note: nstr, laborHoursPerUnit: z.number().nullable() }).strict(),
  change_line: z.object({ lineKey: z.string().min(1).max(20), quantity: z.number().nullable(), room: nstr, note: nstr, remove: z.boolean() }).strict(),
  add_labor: z.object({ description: z.string().max(300), hours: z.number(), room: nstr, note: nstr }).strict(),
  set_scope_notes: z.object({ title: nstr, summary: nstr, scope: nstr, assumptions: z.array(z.string()).nullable() }).strict(),
  add_open_question: z.object({ question: z.string().max(1000) }).strict(),
  finish: z.object({ summary: z.string().max(3000) }).strict(),
} as const;
export type ToolName = keyof typeof TOOL_INPUTS;

/** Tool definitions sent to Claude: strict schemas, and inputs streamed eagerly (validated here before use). */
export const DRAFT_TOOLS: Anthropic.Beta.Messages.BetaTool[] = [
  {
    name: 'search_catalog',
    description: 'Search ProTech’s product catalog. Every word must match the name, brand, model, part number or category. Returns productId, name, brand, model, category, sellPrice (per unit, dollars, pricing rules already applied), msrp, canAdd, labor hours per unit and rack size when known. Use short queries ("Sonos Arc", "in-ceiling speaker", "UniFi U7 Pro", "WattBox"). Only products returned here can go on the draft.',
    input_schema: obj({ query: S, category: nullable(S), limit: nullable({ type: 'integer' }) }),
  },
  {
    name: 'get_pricing_rules',
    description: 'ProTech’s pricing rules include installation rates by crew, the separate per-technician change order rate and cap, and what ProTech OS adds automatically when the draft is saved (project management, mobilization, UniFi markup, service plans, payment terms, validity). Read-only.',
    input_schema: obj({}),
  },
  {
    name: 'get_customer',
    description: 'The customer this consultation is for (name, site address, earlier jobs and proposals) or, when nobody has been picked yet, the suggested customers. Read-only.',
    input_schema: obj({}),
  },
  {
    name: 'add_room',
    description: 'Add a room or area of the house to the draft (for example "Living room", "Primary bedroom", "Rack room", "Outdoor patio"). Use the names said in the call.',
    input_schema: obj({ name: S }),
  },
  {
    name: 'add_line',
    description: 'Put a catalog product on the draft in a room. productId must come from search_catalog in this run and the product must have a price (canAdd). quantity and room must come from the call; when the call did not say, use your best reading, add an open question, and say so in note. system is the group such as "Audio", "Video", "Network", "Security", "Control", "Rack". laborHoursPerUnit: install hours per unit, or null to use the catalog’s. The same product in the same room is merged into one line.',
    input_schema: obj({ productId: S, quantity: { type: 'number' }, room: S, system: nullable(S), note: nullable(S), laborHoursPerUnit: nullable({ type: 'number' }) }),
  },
  {
    name: 'change_line',
    description: 'Change a line already on the draft (by the lineKey add_line returned): its quantity, room or note, or remove it (remove: true).',
    input_schema: obj({ lineKey: S, quantity: nullable({ type: 'number' }), room: nullable(S), note: nullable(S), remove: { type: 'boolean' } }),
  },
  {
    name: 'add_labor',
    description: 'Add labor that is not the install time of one product (for example system programming, pre-wire runs, TV mounting of a client’s own TV). Hours only; the rate comes from the crew. Prefer install hours on the product (add_line laborHoursPerUnit) for equipment.',
    input_schema: obj({ description: S, hours: { type: 'number' }, room: nullable(S), note: nullable(S) }),
  },
  {
    name: 'set_scope_notes',
    description: 'Set the proposal title, a short summary for Ben, the scope of work text (room by room, only what was decided) and assumptions. Pass null to leave a field unchanged.',
    input_schema: obj({ title: nullable(S), summary: nullable(S), scope: nullable(S), assumptions: nullable({ type: 'array', items: S }) }),
  },
  {
    name: 'add_open_question',
    description: 'Record something Ben must decide or confirm before the proposal goes out (a quantity, a model choice, a price, a room, the customer). One question per call, plain words.',
    input_schema: obj({ question: S }),
  },
  {
    name: 'finish',
    description: 'Call once when the draft is complete. summary: two or three sentences for Ben on what was drafted and what needs his attention.',
    input_schema: obj({ summary: S }),
  },
].map((t) => ({ ...t, strict: true, eager_input_streaming: true }));

/** Runs one tool call against the draft. Throws ToolRejected with a plain message the model can act on. */
export async function runDraftTool(state: DraftState, name: string, rawInput: unknown): Promise<unknown> {
  const schema = (TOOL_INPUTS as Record<string, z.ZodType>)[name];
  if (!schema) throw new ToolRejected(`There is no tool named ${name}.`);
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) throw new ToolRejected(`INVALID_INPUT: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ').slice(0, 400)}`);
  const a = parsed.data as never;
  switch (name as ToolName) {
    case 'search_catalog': return state.searchCatalog(a);
    case 'get_pricing_rules': return state.pricingRules();
    case 'get_customer': return state.customer();
    case 'add_room': return state.addRoom(a);
    case 'add_line': return state.addLine(a);
    case 'change_line': return state.changeLine(a);
    case 'add_labor': return state.addLabor(a);
    case 'set_scope_notes': return state.setScopeNotes(a);
    case 'add_open_question': return state.addOpenQuestion(a);
    case 'finish': return state.finish(a);
  }
}
