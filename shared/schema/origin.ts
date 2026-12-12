// Origin Calculator module (Phase 4), ported from the Origin Calculator app (protech-origin-calculator).
// Table and column names are the app's own so Phase 6 can copy production data across unchanged.
// The app's users, role_permissions, password_reset_tokens and session tables are replaced by
// ProTech OS login and roles (D-07, D-14); saved projects point at ProTech OS users.
import { boolean, index, integer, jsonb, pgSchema, real, serial, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projects as coreProjects, users } from './core';

export const origin = pgSchema('origin');

export const originSpeakerSpecs = origin.table('speaker_specs', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  manufacturer: text('manufacturer').notNull().default('Origin Acoustics'),
  series: text('series').notNull().default(''),
  category: text('category').notNull().default(''),
  powerRaw: text('power_raw'),
  powerWatts: integer('power_watts'),
  impedanceRaw: text('impedance_raw'),
  impedanceOhms: real('impedance_ohms'),
  hasLowZ: boolean('has_low_z').notNull().default(true),
  hasHiZ: boolean('has_hi_z').notNull().default(false),
  hiZTaps: jsonb('hi_z_taps').$type<{ wattage: number; voltage: string }[]>().default([]),
  isSubwoofer: boolean('is_subwoofer').notNull().default(false),
  sensitivity: text('sensitivity'),
  frequencyResponse: text('frequency_response'),
  speakerType: text('speaker_type'),
  woofer: text('woofer'),
  tweeter: text('tweeter'),
  mounting: text('mounting'),
  outdoor: text('outdoor'),
  cutout: text('cutout'),
  mountingDepth: text('mounting_depth'),
  dimensions: text('dimensions'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const originAmplifierSpecs = origin.table('amplifier_specs', {
  id: serial('id').primaryKey(),
  model: text('model').notNull().unique(),
  manufacturer: text('manufacturer').notNull().default('Origin Acoustics'),
  series: text('series').notNull().default(''),
  formFactor: text('form_factor'),
  channelsRaw: text('channels_raw'),
  lowZChannels: integer('low_z_channels').notNull().default(0),
  hiZChannels: integer('hi_z_channels').notNull().default(0),
  dante: boolean('dante').notNull().default(false),
  price: real('price'),
  danteBaseModel: text('dante_base_model'),
  outputPower2Ohm: text('output_power_2ohm'),
  outputPower4Ohm: text('output_power_4ohm'),
  outputPower8Ohm: text('output_power_8ohm'),
  outputPowerHiZ: text('output_power_hiz'),
  wattsPerChannel2Ohm: integer('watts_per_channel_2ohm'),
  wattsPerChannel4Ohm: integer('watts_per_channel_4ohm'),
  wattsPerChannel8Ohm: integer('watts_per_channel_8ohm'),
  wattsPerChannelHiZ: integer('watts_per_channel_hiz'),
  btlWatts4Ohm: integer('btl_watts_4ohm'),
  btlWatts8Ohm: integer('btl_watts_8ohm'),
  btlWattsHiZ70V: integer('btl_watts_hiz_70v'),
  btlWattsHiZ100V: integer('btl_watts_hiz_100v'),
  totalSystemPower: integer('total_system_power'),
  powerConsumption: integer('power_consumption'),
  outputCircuitry: text('output_circuitry'),
  thd: text('thd'),
  snr: text('snr'),
  frequencyResponse: text('frequency_response'),
  protection: text('protection'),
  operatingVoltage: text('operating_voltage'),
  operatingTemp: text('operating_temp'),
  dimensions: text('dimensions'),
  weight: text('weight'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/** A saved project: the builder's form values plus the last result (ORG-061). Private to its owner. */
export const originSavedConfigs = origin.table('saved_configs', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  config: jsonb('config').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  shareToken: text('share_token').unique(),
  /** The job (CRM project) this design is for (plan 5.1, SPN-001). */
  coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index('saved_configs_core_project_idx').on(t.coreProjectId)]);

/** Datasheet upload records (ORG-054): metadata only, as in the app (no file bytes are kept). */
export const originDatasheets = origin.table('datasheets', {
  id: serial('id').primaryKey(),
  filename: text('filename').notNull(),
  type: text('type').notNull(),
  status: text('status').notNull().default('pending'),
  extractedData: jsonb('extracted_data'),
  error: text('error'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export type OriginSpeakerSpec = typeof originSpeakerSpecs.$inferSelect;
export type OriginAmplifierSpec = typeof originAmplifierSpecs.$inferSelect;
export type OriginSavedConfig = typeof originSavedConfigs.$inferSelect;
