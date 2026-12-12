-- Consultations (wave 4B, D-43; docs/features/consultations.md CNS-xxx): a recorded consultation arrives (Plaud via
-- Zapier, Plaud's developer webhook, an upload or a pasted transcript), gets a transcript, and Claude drafts a
-- proposal from the ProTech OS catalog. Plain SQL in the `proposals` schema, like 0006/0007/0030. Nothing existing
-- changes; nothing is dropped.

CREATE TABLE proposals.consultations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- zapier | plaud | upload | paste | bot
  source TEXT NOT NULL,
  -- The recording's own id ("plaud:<id>"), so a webhook that fires twice (or both paths) files it once.
  external_id TEXT,
  title TEXT NOT NULL,
  recorded_at timestamptz,
  duration_seconds INTEGER,
  audio_url TEXT,
  audio_file_key TEXT,
  audio_content_type TEXT,
  transcript TEXT,
  -- [{ speaker, start, end, text }]
  segments jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary TEXT,
  -- received | transcribing | drafting | draft_ready | needs_person | failed
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','transcribing','drafting','draft_ready','needs_person','failed')),
  status_reason TEXT,
  customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL,
  -- matched | calendar | picked
  customer_source TEXT,
  customer_suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The latest draft Claude built (rooms, lines, labor, notes, open questions) and the proposal it became.
  draft jsonb,
  quote_id TEXT REFERENCES proposals.quotes(id) ON DELETE SET NULL,
  opportunity_id TEXT REFERENCES proposals.opportunities(id) ON DELETE SET NULL,
  open_questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Ben's extra instructions for the next draft ("Draft again with notes").
  operator_notes TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until timestamptz,
  created_by_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX consultations_external_idx ON proposals.consultations(external_id) WHERE external_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX consultations_status_idx ON proposals.consultations(status, updated_at);--> statement-breakpoint
CREATE INDEX consultations_recorded_idx ON proposals.consultations(recorded_at DESC);--> statement-breakpoint
CREATE INDEX consultations_quote_idx ON proposals.consultations(quote_id);--> statement-breakpoint

-- One row per transcription or drafting run: timing, model, tokens and what happened (for cost and support).
CREATE TABLE proposals.consultation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id uuid NOT NULL REFERENCES proposals.consultations(id) ON DELETE CASCADE,
  -- transcribe | draft
  kind TEXT NOT NULL,
  -- running | ok | needs_person | failed
  status TEXT NOT NULL DEFAULT 'running',
  model TEXT,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ms INTEGER,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  -- Estimated cost in hundredths of a cent (so small runs do not round to zero).
  cost_micro_cents BIGINT NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  rejected_calls INTEGER NOT NULL DEFAULT 0,
  quote_id TEXT,
  error TEXT,
  log jsonb NOT NULL DEFAULT '[]'::jsonb
);--> statement-breakpoint
CREATE INDEX consultation_runs_consultation_idx ON proposals.consultation_runs(consultation_id, started_at DESC);--> statement-breakpoint

-- Keys an admin generates or pastes on the Integrations page (Ben does not want to touch Vercel): the Plaud
-- webhook secret (hash always; sealed copy for signature checks when DATA_ENCRYPTION_KEY is set) and pasted
-- Deepgram / Claude keys (sealed with DATA_ENCRYPTION_KEY). Values are never returned by any API.
CREATE TABLE proposals.consultation_secrets (
  key TEXT PRIMARY KEY,
  hash TEXT,
  sealed TEXT,
  hint TEXT,
  updated_by_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
