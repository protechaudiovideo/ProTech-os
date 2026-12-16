-- ProTech Sign source schema, REBUILT FROM THE APP'S CODE. The app's hand-written SQL migrations
-- (artifacts/api-server/migrations/*.sql) are not in its snapshot (gitignored; the Replit folder lists as empty),
-- so there is no schema code to run (docs/features/sign.md "Data", open question 2). Tables and columns are every
-- one the app's SQL reads or writes (artifacts/api-server/src/**); types, defaults and keys are assumptions:
--   - ids are uuid (the app makes them with randomUUID and checks /^[a-f0-9-]{36}$/), sign_settings.id is integer 1
--   - times are timestamptz (the app calls .toISOString() on them; the copy also handles timestamp without time zone)
--   - sign_audit.sequence is a bigserial (the app orders by it and never writes it)
--   - sign_uploads is keyed by object_path, sign_rate_limits by key; sign_email_attempts has no created_at
--   - RLS is enabled with no policies ("RLS is enabled without public policies", app checklist); the owner reads
-- The live database must be compared with this (information_schema or pg_dump --schema-only) at the rehearsal.

CREATE TABLE public.sign_documents (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    status text DEFAULT 'Draft' NOT NULL,
    original_path text NOT NULL,
    original_hash text NOT NULL,
    prepared_path text NOT NULL,
    prepared_hash text NOT NULL,
    final_path text,
    final_hash text,
    certificate_path text,
    page_count integer NOT NULL,
    sequential boolean DEFAULT false NOT NULL,
    message text DEFAULT '' NOT NULL,
    expiration_days integer DEFAULT 30 NOT NULL,
    expires_at timestamp with time zone,
    sent_at timestamp with time zone,
    completed_at timestamp with time zone,
    last_reminder_at timestamp with time zone,
    origin text,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.sign_recipients (
    id uuid PRIMARY KEY,
    document_id uuid NOT NULL REFERENCES public.sign_documents(id) ON DELETE CASCADE,
    name text DEFAULT '' NOT NULL,
    email text NOT NULL,
    role text DEFAULT 'Client' NOT NULL,
    signing_order integer DEFAULT 1 NOT NULL,
    require_code boolean DEFAULT false NOT NULL,
    status text DEFAULT 'Pending' NOT NULL,
    viewed_at timestamp with time zone,
    signed_at timestamp with time zone,
    token_hash text UNIQUE,
    code_hash text,
    code_expires timestamp with time zone,
    code_attempts integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.sign_fields (
    id uuid PRIMARY KEY,
    document_id uuid NOT NULL REFERENCES public.sign_documents(id) ON DELETE CASCADE,
    recipient_id uuid NOT NULL REFERENCES public.sign_recipients(id) ON DELETE CASCADE,
    data jsonb NOT NULL,
    value text
);

CREATE TABLE public.sign_audit (
    id uuid PRIMARY KEY,
    sequence bigserial NOT NULL UNIQUE,
    document_id uuid NOT NULL,
    document_title text NOT NULL,
    action text NOT NULL,
    actor text NOT NULL,
    detail text DEFAULT '' NOT NULL,
    ip text DEFAULT '' NOT NULL,
    user_agent text DEFAULT '' NOT NULL,
    version integer NOT NULL,
    created_at timestamp with time zone NOT NULL,
    previous_hash text NOT NULL,
    event_hash text NOT NULL
);

CREATE TABLE public.sign_templates (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    category text DEFAULT '' NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.sign_contacts (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL UNIQUE,
    role text DEFAULT 'Client' NOT NULL,
    company text DEFAULT '' NOT NULL
);

CREATE TABLE public.sign_settings (
    id integer PRIMARY KEY,
    data jsonb NOT NULL
);

CREATE TABLE public.sign_uploads (
    object_path text PRIMARY KEY,
    owner_id text NOT NULL,
    name text NOT NULL,
    size integer NOT NULL,
    content_type text NOT NULL,
    consumed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.sign_email_jobs (
    id uuid PRIMARY KEY,
    document_id uuid NOT NULL,
    kind text NOT NULL,
    recipient text NOT NULL,
    payload text,
    status text DEFAULT 'Queued' NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt timestamp with time zone DEFAULT now() NOT NULL,
    provider_id text,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.sign_email_attempts (
    id uuid PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES public.sign_email_jobs(id) ON DELETE CASCADE,
    attempt integer NOT NULL,
    http_status integer,
    outcome text NOT NULL
);

CREATE TABLE public.sign_rate_limits (
    key text PRIMARY KEY,
    hits integer DEFAULT 1 NOT NULL,
    resets_at timestamp with time zone NOT NULL
);

ALTER TABLE public.sign_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_email_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_email_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sign_rate_limits ENABLE ROW LEVEL SECURITY;
