-- ProTech Projects source schema: the Replit app's Drizzle schema (shared/schema.ts and shared/models,
-- Replit snapshot) applied with its own drizzle-kit push, then pg_dump --schema-only --no-owner. The
-- tables and columns the app's start-up guards add (dtools-import.ts, mcp-store.ts, feature-settings.ts)
-- are all in that Drizzle schema. The session table is the Drizzle 'sessions' table (connect-pg-simple
-- runs with createTableIfMissing: false). See docs/datamove.md "Fixture recipe".
--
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
-- Name: admin_audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_audit_logs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    actor_id character varying NOT NULL,
    actor_name character varying(255),
    target_user_id character varying,
    target_user_name character varying(255),
    action character varying(50) NOT NULL,
    details text,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: dropdown_options; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dropdown_options (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    type character varying(50) NOT NULL,
    value character varying(255) NOT NULL,
    color character varying(50),
    sort_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: dtools_import_baseline; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dtools_import_baseline (
    dtools_project_id character varying(255) NOT NULL,
    last_seen_at timestamp without time zone DEFAULT now() NOT NULL,
    baseline_at timestamp without time zone DEFAULT now() NOT NULL,
    last_system_state character varying(100),
    last_stage_group character varying(100),
    last_stage character varying(100),
    last_is_archived boolean,
    last_is_actual_project boolean DEFAULT false NOT NULL,
    auto_import_eligible boolean DEFAULT false NOT NULL,
    import_consumed boolean DEFAULT false NOT NULL
);


--
-- Name: dtools_import_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dtools_import_runs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    trigger character varying(30) NOT NULL,
    status character varying(30) NOT NULL,
    started_at timestamp without time zone DEFAULT now() NOT NULL,
    completed_at timestamp without time zone,
    projects_seen integer DEFAULT 0 NOT NULL,
    candidates integer DEFAULT 0 NOT NULL,
    imported integer DEFAULT 0 NOT NULL,
    skipped integer DEFAULT 0 NOT NULL,
    error text,
    details jsonb
);


--
-- Name: dtools_import_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dtools_import_settings (
    id character varying(100) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    baseline_established_at timestamp without time zone,
    next_check_at timestamp without time zone,
    last_checked_at timestamp without time zone,
    last_successful_at timestamp without time zone,
    last_error text,
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: feature_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feature_settings (
    id character varying(100) NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: inventory_deduction_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_deduction_outbox (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_item_id character varying NOT NULL,
    event_kind character varying(10) DEFAULT 'deduct'::character varying NOT NULL,
    deduct_cycle integer DEFAULT 1 NOT NULL,
    pending_departure jsonb,
    project_id character varying NOT NULL,
    from_status character varying(255) NOT NULL,
    to_status character varying(255) NOT NULL,
    payload jsonb NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    last_http_status integer,
    delivered_at timestamp with time zone,
    result character varying(50),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: item_activity_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_activity_log (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    item_id character varying NOT NULL,
    user_id character varying,
    user_name character varying(255),
    field_name character varying(100) NOT NULL,
    old_value text,
    new_value text,
    change_type character varying(50) DEFAULT 'update'::character varying,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: item_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_comments (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    item_id character varying NOT NULL,
    user_id character varying,
    user_name character varying(255),
    content text NOT NULL,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: item_manuals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_manuals (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    item_id character varying NOT NULL,
    manual_id character varying NOT NULL,
    match_score numeric(5,2),
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.items (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_id character varying NOT NULL,
    "group" character varying(100),
    location character varying(255),
    system character varying(255),
    item_type character varying(100),
    item_name text,
    item_description text,
    qty_required integer DEFAULT 0,
    qty_ordered integer DEFAULT 0,
    qty_from_locker integer DEFAULT 0,
    pickup_location_1 character varying(255),
    pickup_location_2 character varying(255),
    last_updated_status_1 character varying(255) DEFAULT 'Not Ordered'::character varying,
    last_updated_status_2 character varying(255),
    status_1_updated_at timestamp without time zone,
    status_2_updated_at timestamp without time zone,
    in_bin_ready character varying(50) DEFAULT 'No'::character varying,
    bin_label character varying(100),
    install_location text,
    installed character varying(50) DEFAULT 'No'::character varying,
    serial_mac_ip text,
    cost_per_unit numeric(12,2) DEFAULT '0'::numeric,
    discount numeric(12,2) DEFAULT '0'::numeric,
    extended_cost numeric(12,2) DEFAULT '0'::numeric,
    warranty_return_window character varying(255),
    invoice_po_number character varying(255),
    comments text,
    inventory_reserved_note text,
    backend character varying(255),
    brand character varying(255),
    category character varying(255),
    who_supplies_item character varying(255),
    vendor character varying(255),
    order_date date,
    estimated_arrival_date date,
    actual_arrival_date date,
    model_part_sku character varying(255),
    tested_provisioned character varying(50) DEFAULT 'No'::character varying,
    updated_by_user_id character varying,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: mcp_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_audit (
    id bigint NOT NULL,
    credential_id text,
    event character varying(40) NOT NULL,
    tool character varying(100),
    outcome character varying(40) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_audit_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_audit_id_seq OWNED BY public.mcp_audit.id;


--
-- Name: mcp_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_credentials (
    id text NOT NULL,
    name character varying(100) NOT NULL,
    prefix character varying(16) NOT NULL,
    token_hash character(64) NOT NULL,
    scopes text[] NOT NULL,
    owner_id text NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_rate_limits (
    key text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    count integer NOT NULL
);


--
-- Name: package_item_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_item_links (
    package_id character varying NOT NULL,
    project_item_id character varying NOT NULL,
    set_by character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: package_sync_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_sync_log (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    run_id character varying NOT NULL,
    trigger character varying NOT NULL,
    project_id character varying NOT NULL,
    package_id character varying NOT NULL,
    project_item_id character varying,
    decision character varying NOT NULL,
    reason text NOT NULL,
    from_status character varying,
    to_status character varying,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: package_sync_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_sync_state (
    package_id character varying NOT NULL,
    project_item_id character varying NOT NULL,
    last_package_status character varying NOT NULL,
    last_target_status character varying,
    applied_at timestamp with time zone
);


--
-- Name: product_manuals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_manuals (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name character varying(500) NOT NULL,
    file_name character varying(500) NOT NULL,
    file_url character varying(1000) NOT NULL,
    file_size integer,
    uploaded_by character varying,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: project_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_documents (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_id character varying NOT NULL,
    file_name character varying(500) NOT NULL,
    storage_key character varying(1000) NOT NULL,
    category character varying(50) NOT NULL,
    mime_type character varying(255) NOT NULL,
    file_size integer NOT NULL,
    uploaded_by character varying,
    uploaded_by_name character varying(255),
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name character varying(255) NOT NULL,
    project_date date,
    notes text,
    scope_of_work text,
    client_name character varying(255),
    site_address text,
    client_phone character varying(50),
    client_email character varying(255),
    company_cam_url text,
    wifi_current_name text,
    wifi_current_password text,
    wifi_change_requested boolean DEFAULT false NOT NULL,
    wifi_new_name text,
    wifi_new_password text,
    calendar_last_sync_at timestamp without time zone,
    status character varying(50) DEFAULT 'Active'::character varying,
    created_by_id character varying,
    dtools_project_id character varying(255),
    dtools_project_number character varying(50),
    dtools_last_sync_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    sid character varying NOT NULL,
    sess jsonb NOT NULL,
    expire timestamp without time zone NOT NULL
);


--
-- Name: technician_checklists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.technician_checklists (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_id character varying NOT NULL,
    sections jsonb DEFAULT '[]'::jsonb NOT NULL,
    source_scope text,
    source_hash character varying(64),
    status character varying(30) DEFAULT 'draft'::character varying NOT NULL,
    generation_version character varying(100),
    revision character varying(100) DEFAULT gen_random_uuid(),
    generation_error text,
    generated_at timestamp without time zone,
    updated_by character varying,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    role character varying(50) DEFAULT 'Technician'::character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    email character varying NOT NULL,
    password character varying(255),
    first_name character varying,
    last_name character varying,
    profile_image_url character varying,
    role character varying(20) DEFAULT 'user'::character varying NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    last_login_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: mcp_audit id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_audit ALTER COLUMN id SET DEFAULT nextval('public.mcp_audit_id_seq'::regclass);


--
-- Name: admin_audit_logs admin_audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT admin_audit_logs_pkey PRIMARY KEY (id);


--
-- Name: dropdown_options dropdown_options_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dropdown_options
    ADD CONSTRAINT dropdown_options_pkey PRIMARY KEY (id);


--
-- Name: dtools_import_baseline dtools_import_baseline_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_import_baseline
    ADD CONSTRAINT dtools_import_baseline_pkey PRIMARY KEY (dtools_project_id);


--
-- Name: dtools_import_runs dtools_import_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_import_runs
    ADD CONSTRAINT dtools_import_runs_pkey PRIMARY KEY (id);


--
-- Name: dtools_import_settings dtools_import_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_import_settings
    ADD CONSTRAINT dtools_import_settings_pkey PRIMARY KEY (id);


--
-- Name: feature_settings feature_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_settings
    ADD CONSTRAINT feature_settings_pkey PRIMARY KEY (id);


--
-- Name: inventory_deduction_outbox inventory_deduction_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_deduction_outbox
    ADD CONSTRAINT inventory_deduction_outbox_pkey PRIMARY KEY (id);


--
-- Name: item_activity_log item_activity_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_activity_log
    ADD CONSTRAINT item_activity_log_pkey PRIMARY KEY (id);


--
-- Name: item_comments item_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_comments
    ADD CONSTRAINT item_comments_pkey PRIMARY KEY (id);


--
-- Name: item_manuals item_manuals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_manuals
    ADD CONSTRAINT item_manuals_pkey PRIMARY KEY (id);


--
-- Name: items items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_pkey PRIMARY KEY (id);


--
-- Name: mcp_audit mcp_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_audit
    ADD CONSTRAINT mcp_audit_pkey PRIMARY KEY (id);


--
-- Name: mcp_credentials mcp_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_credentials
    ADD CONSTRAINT mcp_credentials_pkey PRIMARY KEY (id);


--
-- Name: mcp_credentials mcp_credentials_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_credentials
    ADD CONSTRAINT mcp_credentials_token_hash_unique UNIQUE (token_hash);


--
-- Name: mcp_rate_limits mcp_rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_rate_limits
    ADD CONSTRAINT mcp_rate_limits_pkey PRIMARY KEY (key);


--
-- Name: package_sync_log package_sync_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_sync_log
    ADD CONSTRAINT package_sync_log_pkey PRIMARY KEY (id);


--
-- Name: product_manuals product_manuals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_manuals
    ADD CONSTRAINT product_manuals_pkey PRIMARY KEY (id);


--
-- Name: project_documents project_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_documents
    ADD CONSTRAINT project_documents_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (sid);


--
-- Name: technician_checklists technician_checklists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.technician_checklists
    ADD CONSTRAINT technician_checklists_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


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
-- Name: IDX_session_expire; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_session_expire" ON public.sessions USING btree (expire);


--
-- Name: idx_activity_log_item_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_activity_log_item_id ON public.item_activity_log USING btree (item_id);


--
-- Name: idx_audit_logs_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_actor ON public.admin_audit_logs USING btree (actor_id);


--
-- Name: idx_audit_logs_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_created ON public.admin_audit_logs USING btree (created_at);


--
-- Name: idx_audit_logs_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_target ON public.admin_audit_logs USING btree (target_user_id);


--
-- Name: idx_dtools_import_runs_started_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dtools_import_runs_started_at ON public.dtools_import_runs USING btree (started_at);


--
-- Name: idx_item_comments_item_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_item_comments_item_id ON public.item_comments USING btree (item_id);


--
-- Name: idx_item_manuals_item_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_item_manuals_item_id ON public.item_manuals USING btree (item_id);


--
-- Name: idx_item_manuals_manual_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_item_manuals_manual_id ON public.item_manuals USING btree (manual_id);


--
-- Name: idx_items_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_items_group ON public.items USING btree ("group");


--
-- Name: idx_items_in_bin_ready; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_items_in_bin_ready ON public.items USING btree (in_bin_ready);


--
-- Name: idx_items_project_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_items_project_id ON public.items USING btree (project_id);


--
-- Name: idx_project_documents_project_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_project_documents_project_id ON public.project_documents USING btree (project_id);


--
-- Name: inventory_deduction_outbox_deduct_cycle_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_deduction_outbox_deduct_cycle_unique ON public.inventory_deduction_outbox USING btree (project_item_id, deduct_cycle) WHERE ((event_kind)::text = 'deduct'::text);


--
-- Name: mcp_audit_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_audit_created_idx ON public.mcp_audit USING btree (created_at);


--
-- Name: package_item_links_pair_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX package_item_links_pair_unique ON public.package_item_links USING btree (package_id, project_item_id);


--
-- Name: package_sync_log_project_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_sync_log_project_created ON public.package_sync_log USING btree (project_id, created_at);


--
-- Name: package_sync_state_pair_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX package_sync_state_pair_unique ON public.package_sync_state USING btree (package_id, project_item_id);


--
-- Name: projects_dtools_project_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX projects_dtools_project_id_unique ON public.projects USING btree (dtools_project_id);


--
-- Name: technician_checklists_project_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX technician_checklists_project_id_unique ON public.technician_checklists USING btree (project_id);


--
-- Name: item_activity_log item_activity_log_item_id_items_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_activity_log
    ADD CONSTRAINT item_activity_log_item_id_items_id_fk FOREIGN KEY (item_id) REFERENCES public.items(id) ON DELETE CASCADE;


--
-- Name: item_comments item_comments_item_id_items_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_comments
    ADD CONSTRAINT item_comments_item_id_items_id_fk FOREIGN KEY (item_id) REFERENCES public.items(id) ON DELETE CASCADE;


--
-- Name: item_manuals item_manuals_item_id_items_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_manuals
    ADD CONSTRAINT item_manuals_item_id_items_id_fk FOREIGN KEY (item_id) REFERENCES public.items(id) ON DELETE CASCADE;


--
-- Name: item_manuals item_manuals_manual_id_product_manuals_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_manuals
    ADD CONSTRAINT item_manuals_manual_id_product_manuals_id_fk FOREIGN KEY (manual_id) REFERENCES public.product_manuals(id) ON DELETE CASCADE;


--
-- Name: items items_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_documents project_documents_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_documents
    ADD CONSTRAINT project_documents_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: technician_checklists technician_checklists_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.technician_checklists
    ADD CONSTRAINT technician_checklists_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


