-- Timeclock (TimeTrack Pro) source schema: the app's Drizzle schema (shared/schema.ts, Replit snapshot) applied
-- with its own drizzle-kit push, plus connect-pg-simple's session table (table.sql; the app creates it on start),
-- then pg_dump --schema-only --no-owner. See docs/datamove.md "Fixture recipe".
--
-- PostgreSQL database dump
--


-- Dumped from database version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)
-- Dumped by pg_dump version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    key character varying NOT NULL,
    value text NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: clock_in_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clock_in_requests (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    requested_clock_in_time timestamp without time zone NOT NULL,
    requested_clock_out_time timestamp without time zone,
    break_minutes integer,
    location_type text NOT NULL,
    project_id character varying,
    notes text,
    latitude double precision,
    longitude double precision,
    address text,
    time_entry_id character varying,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp without time zone,
    reviewed_by character varying,
    rejection_reason text
);


--
-- Name: clock_out_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clock_out_requests (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    time_entry_id character varying NOT NULL,
    requested_clock_out_time timestamp without time zone NOT NULL,
    original_clock_out_time timestamp without time zone,
    address text,
    notes text,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp without time zone,
    reviewed_by character varying,
    rejection_reason text
);


--
-- Name: mcp_audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_audit_events (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    service_account_id character varying,
    tool_name text NOT NULL,
    action text NOT NULL,
    target_type text,
    target_id text,
    reason text,
    input_hash text,
    before_data jsonb,
    after_data jsonb,
    outcome text NOT NULL,
    error_message text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_idempotency_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_idempotency_records (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    service_account_id character varying NOT NULL,
    idempotency_key character varying(128) NOT NULL,
    input_hash text NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_service_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_service_accounts (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    token_prefix character varying(16) NOT NULL,
    token_hash text NOT NULL,
    scopes text[] DEFAULT ARRAY['admin:read'::text, 'admin:write'::text] NOT NULL,
    expires_at timestamp without time zone,
    revoked_at timestamp without time zone,
    last_used_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by character varying NOT NULL
);


--
-- Name: paychecks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.paychecks (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    period_start timestamp without time zone NOT NULL,
    period_end timestamp without time zone NOT NULL,
    hourly_rate double precision NOT NULL,
    total_minutes integer NOT NULL,
    overtime_minutes integer DEFAULT 0 NOT NULL,
    pto_minutes integer DEFAULT 0 NOT NULL,
    total_pay double precision NOT NULL,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by character varying NOT NULL,
    auto_generated boolean DEFAULT false,
    wise_transfer_id character varying,
    wise_status text,
    wise_currency text DEFAULT 'USD'::text
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    client_name text,
    address text,
    status text DEFAULT 'active'::text NOT NULL
);


--
-- Name: pto_allowances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pto_allowances (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    year integer NOT NULL,
    leave_type text DEFAULT 'pto'::text NOT NULL,
    minutes integer DEFAULT 0 NOT NULL
);


--
-- Name: pto_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pto_requests (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    date text NOT NULL,
    leave_type text DEFAULT 'pto'::text NOT NULL,
    source_event_id text,
    minutes integer NOT NULL,
    notes text,
    status text DEFAULT 'pending'::text NOT NULL,
    review_note text,
    reviewed_by character varying,
    reviewed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quickbooks_employee_map; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quickbooks_employee_map (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    qb_employee_id character varying NOT NULL,
    qb_employee_name text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quickbooks_sync_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quickbooks_sync_log (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    period_start timestamp without time zone NOT NULL,
    period_end timestamp without time zone NOT NULL,
    status text DEFAULT 'success'::text NOT NULL,
    entries_synced integer DEFAULT 0 NOT NULL,
    regular_minutes integer DEFAULT 0 NOT NULL,
    overtime_minutes integer DEFAULT 0 NOT NULL,
    error_message text,
    synced_by character varying,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: quickbooks_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quickbooks_tokens (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    realm_id character varying NOT NULL,
    access_token text NOT NULL,
    refresh_token text NOT NULL,
    access_token_expires_at timestamp without time zone NOT NULL,
    refresh_token_expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    sid character varying NOT NULL,
    sess json NOT NULL,
    expire timestamp(6) without time zone NOT NULL
);


--
-- Name: time_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.time_entries (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    clock_in_time timestamp without time zone NOT NULL,
    clock_out_time timestamp without time zone,
    location_type text NOT NULL,
    project_id character varying,
    notes text,
    break_minutes integer DEFAULT 0,
    break_start_time timestamp without time zone,
    is_manual boolean DEFAULT false,
    latitude double precision,
    longitude double precision,
    address text
);


--
-- Name: user_calendar_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_calendar_credentials (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    access_token text NOT NULL,
    refresh_token text,
    expires_at timestamp without time zone,
    scope text,
    google_email text
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    username text NOT NULL,
    email text,
    password text,
    first_name text NOT NULL,
    last_name text NOT NULL,
    role text DEFAULT 'technician'::text,
    employment_type text DEFAULT 'employee'::text NOT NULL,
    login_enabled boolean DEFAULT true NOT NULL,
    vendor_company text,
    end_date text,
    display_name text,
    digest_excluded_emails text[] DEFAULT '{}'::text[],
    hourly_rate double precision,
    follow_up_reminders boolean DEFAULT false,
    clock_out_reminder_snoozed_until timestamp without time zone,
    clock_in_reminder_snoozed_until timestamp without time zone,
    clock_in_reminder_time text DEFAULT '09:00'::text,
    clock_out_reminder_time text DEFAULT '17:00'::text,
    reminders_muted_until timestamp without time zone,
    drive_time_allowance integer DEFAULT 45,
    notify_clock_events boolean DEFAULT true,
    notify_reminders boolean DEFAULT true,
    notify_approvals boolean DEFAULT true,
    notify_calendar_digest boolean DEFAULT true,
    notify_drive_alerts boolean DEFAULT true,
    is_active boolean DEFAULT true NOT NULL,
    CONSTRAINT users_employment_type_check CHECK ((employment_type = ANY (ARRAY['employee'::text, 'subcontractor'::text]))),
    CONSTRAINT users_tracking_only_check CHECK (((employment_type <> 'subcontractor'::text) OR ((login_enabled = false) AND (password IS NULL) AND (role IS NULL))))
);


--
-- Name: wise_recipients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.wise_recipients (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    wise_recipient_id integer,
    name text NOT NULL,
    email text,
    currency text DEFAULT 'USD'::text NOT NULL,
    account_type text NOT NULL,
    account_details text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);


--
-- Name: clock_in_requests clock_in_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clock_in_requests
    ADD CONSTRAINT clock_in_requests_pkey PRIMARY KEY (id);


--
-- Name: clock_out_requests clock_out_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clock_out_requests
    ADD CONSTRAINT clock_out_requests_pkey PRIMARY KEY (id);


--
-- Name: mcp_audit_events mcp_audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_audit_events
    ADD CONSTRAINT mcp_audit_events_pkey PRIMARY KEY (id);


--
-- Name: mcp_idempotency_records mcp_idempotency_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_idempotency_records
    ADD CONSTRAINT mcp_idempotency_records_pkey PRIMARY KEY (id);


--
-- Name: mcp_service_accounts mcp_service_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_service_accounts
    ADD CONSTRAINT mcp_service_accounts_pkey PRIMARY KEY (id);


--
-- Name: mcp_service_accounts mcp_service_accounts_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_service_accounts
    ADD CONSTRAINT mcp_service_accounts_token_hash_unique UNIQUE (token_hash);


--
-- Name: paychecks paychecks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.paychecks
    ADD CONSTRAINT paychecks_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: pto_allowances pto_allowances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pto_allowances
    ADD CONSTRAINT pto_allowances_pkey PRIMARY KEY (id);


--
-- Name: pto_requests pto_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pto_requests
    ADD CONSTRAINT pto_requests_pkey PRIMARY KEY (id);


--
-- Name: quickbooks_employee_map quickbooks_employee_map_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quickbooks_employee_map
    ADD CONSTRAINT quickbooks_employee_map_pkey PRIMARY KEY (id);


--
-- Name: quickbooks_sync_log quickbooks_sync_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quickbooks_sync_log
    ADD CONSTRAINT quickbooks_sync_log_pkey PRIMARY KEY (id);


--
-- Name: quickbooks_tokens quickbooks_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quickbooks_tokens
    ADD CONSTRAINT quickbooks_tokens_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (sid);


--
-- Name: time_entries time_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_entries
    ADD CONSTRAINT time_entries_pkey PRIMARY KEY (id);


--
-- Name: user_calendar_credentials user_calendar_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_calendar_credentials
    ADD CONSTRAINT user_calendar_credentials_pkey PRIMARY KEY (id);


--
-- Name: user_calendar_credentials user_calendar_credentials_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_calendar_credentials
    ADD CONSTRAINT user_calendar_credentials_user_id_unique UNIQUE (user_id);


--
-- Name: users users_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_unique UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_unique UNIQUE (username);


--
-- Name: wise_recipients wise_recipients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.wise_recipients
    ADD CONSTRAINT wise_recipients_pkey PRIMARY KEY (id);


--
-- Name: IDX_session_expire; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_session_expire" ON public.session USING btree (expire);


--
-- Name: mcp_idempotency_service_key_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mcp_idempotency_service_key_unique ON public.mcp_idempotency_records USING btree (service_account_id, idempotency_key);


--
-- Name: pto_allowances_user_year_type; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX pto_allowances_user_year_type ON public.pto_allowances USING btree (user_id, year, leave_type);


--
-- Name: pto_requests_source_event_day; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX pto_requests_source_event_day ON public.pto_requests USING btree (user_id, source_event_id, date);


--
-- Name: pto_allowances pto_allowances_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pto_allowances
    ADD CONSTRAINT pto_allowances_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: pto_requests pto_requests_reviewed_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pto_requests
    ADD CONSTRAINT pto_requests_reviewed_by_users_id_fk FOREIGN KEY (reviewed_by) REFERENCES public.users(id);


--
-- Name: pto_requests pto_requests_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pto_requests
    ADD CONSTRAINT pto_requests_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- PostgreSQL database dump complete
--


