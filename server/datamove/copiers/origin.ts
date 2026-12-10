// Origin Calculator → origin schema (docs/features/origin-calculator.md, "ProTech OS status").
// Source schema: the app's Drizzle schema (lib/db/src/schema) plus connect-pg-simple's session table.
// The catalog keeps its ids because saved projects refer to speakers by id. ProTech OS seeds the same
// catalog from the app's seed files on an empty database, so the copy replaces those seeded rows with
// production's (prices and specs edited on the Database page) — that is what replaceSeeded allows.
import { originAmplifierSpecs, originDatasheets, originSavedConfigs, originSpeakerSpecs } from '@shared/schema';
import { loadSourceUsers, type SourceUser } from '../matching';
import { pick, skip, type Copier } from '../types';

export const NO_OWNER = 'owner has no ProTech OS user';

const SPEAKER_COLUMNS = [
  'id', 'name', 'manufacturer', 'series', 'category', 'power_raw', 'power_watts', 'impedance_raw', 'impedance_ohms', 'has_low_z', 'has_hi_z',
  'hi_z_taps', 'is_subwoofer', 'sensitivity', 'frequency_response', 'speaker_type', 'woofer', 'tweeter', 'mounting', 'outdoor', 'cutout',
  'mounting_depth', 'dimensions', 'notes', 'created_at', 'updated_at',
];

const AMPLIFIER_COLUMNS = [
  'id', 'model', 'manufacturer', 'series', 'form_factor', 'channels_raw', 'low_z_channels', 'hi_z_channels', 'dante', 'price', 'dante_base_model',
  'output_power_2ohm', 'output_power_4ohm', 'output_power_8ohm', 'output_power_hiz', 'watts_per_channel_2ohm', 'watts_per_channel_4ohm',
  'watts_per_channel_8ohm', 'watts_per_channel_hiz', 'btl_watts_4ohm', 'btl_watts_8ohm', 'btl_watts_hiz_70v', 'btl_watts_hiz_100v',
  'total_system_power', 'power_consumption', 'output_circuitry', 'thd', 'snr', 'frequency_response', 'protection', 'operating_voltage',
  'operating_temp', 'dimensions', 'weight', 'notes', 'created_at', 'updated_at',
];

const DATASHEET_COLUMNS = ['id', 'filename', 'type', 'status', 'extracted_data', 'error', 'created_at'];

export const originCopier: Copier = {
  key: 'origin',
  label: 'Origin Calculator',
  envVar: 'SRC_ORIGIN_DATABASE_URL',
  ignoredTables: {
    users: 'Logins: ProTech OS login replaces them (D-07). Read only to match project owners by email.',
    role_permissions: 'The app’s role editor: ProTech OS roles replace it (D-14).',
    password_reset_tokens: 'Password reset links: ProTech OS login replaces them.',
    session: 'Login sessions: ProTech OS login replaces them.',
    // Replit's OpenAI chat template: schema files exist but the app never exported or used them.
    conversations: 'Unused chat template table (no route reads it).',
    messages: 'Unused chat template table (no route reads it).',
  },
  steps: [
    {
      key: 'speaker_specs',
      label: 'Speakers',
      source: { table: 'speaker_specs', key: 'id', columns: SPEAKER_COLUMNS },
      target: originSpeakerSpecs,
      replaceSeeded: true,
      transform: (row) => pick(row, SPEAKER_COLUMNS),
    },
    {
      key: 'amplifier_specs',
      label: 'Amplifiers',
      source: { table: 'amplifier_specs', key: 'id', columns: AMPLIFIER_COLUMNS },
      target: originAmplifierSpecs,
      replaceSeeded: true,
      money: [{ label: 'Amplifier prices', source: 'price', target: 'price' }],
      transform: (row) => pick(row, AMPLIFIER_COLUMNS),
    },
    {
      key: 'saved_configs',
      label: 'Saved projects',
      source: { table: 'saved_configs', key: 'id', columns: ['id', 'name', 'config', 'user_id', 'share_token', 'created_at', 'updated_at'] },
      target: originSavedConfigs,
      async prepare(ctx) {
        ctx.state.users = await loadSourceUsers(ctx.source, { table: 'users', id: 'id', email: 'email', name: ['first_name', 'last_name'] });
      },
      transform(row, ctx) {
        const owner = (ctx.state.users as Map<string, SourceUser>).get(String(row.user_id));
        const userId = ctx.person(owner?.email, { name: owner?.name || `Origin user #${row.user_id}`, what: 'Origin saved projects', ref: `saved_configs #${row.id}` });
        if (!userId) return skip(NO_OWNER);
        return { ...pick(row, ['id', 'name', 'config', 'share_token', 'created_at', 'updated_at']), user_id: userId };
      },
    },
    {
      key: 'datasheets',
      label: 'Datasheet upload records',
      source: { table: 'datasheets', key: 'id', columns: DATASHEET_COLUMNS },
      target: originDatasheets,
      transform: (row) => pick(row, DATASHEET_COLUMNS),
    },
  ],
};
