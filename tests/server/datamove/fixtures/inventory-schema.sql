-- ProTech Inventory source schema: the Replit app's Drizzle schema (shared/schema.ts, Replit snapshot)
-- applied with its own drizzle-kit push, plus connect-pg-simple's session table (table.sql; the app
-- creates it at start-up), then pg_dump --schema-only --no-owner. See docs/datamove.md "Fixture recipe".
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

--
-- Name: consumable_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.consumable_status AS ENUM (
    'filled',
    'good',
    'mid',
    'low',
    'empty',
    'ordered'
);


--
-- Name: item_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.item_category AS ENUM (
    'device',
    'equipment',
    'consumable',
    'wire'
);


--
-- Name: item_condition; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.item_condition AS ENUM (
    'brand_new',
    'new_opened',
    'used'
);


--
-- Name: location_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.location_type AS ENUM (
    'van',
    'packout',
    'warehouse'
);


--
-- Name: project_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.project_status AS ENUM (
    'inventory',
    'locker',
    'van',
    'on_site'
);


--
-- Name: sundry_tracking_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.sundry_tracking_mode AS ENUM (
    'status',
    'quantity'
);


--
-- Name: user_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.user_role AS ENUM (
    'admin',
    'technician',
    'viewer'
);


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: alert_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alert_outbox (
    flag_id character varying NOT NULL,
    payload text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    id integer DEFAULT 1 NOT NULL,
    allowed_email_domain text,
    lock_timeout_seconds integer DEFAULT 90 NOT NULL,
    slack_webhook_url text,
    slack_enabled boolean DEFAULT false NOT NULL,
    slack_channel_name text,
    icon_color text,
    sms_enabled boolean DEFAULT false NOT NULL,
    clicksend_username text,
    clicksend_api_key text,
    clicksend_number text
);


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id character varying,
    entity_name text,
    location_path text,
    before_values json,
    after_values json,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversations (
    id integer NOT NULL,
    title text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: conversations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.conversations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: conversations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.conversations_id_seq OWNED BY public.conversations.id;


--
-- Name: folder_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folder_groups (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    folder_id character varying NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: folder_sections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folder_sections (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    folder_id character varying NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folders (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    location_id character varying NOT NULL,
    parent_folder_id character varying,
    name text NOT NULL,
    slug text,
    icon text,
    icon_color text,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.items (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    folder_id character varying NOT NULL,
    group_id character varying,
    origin_folder_id text,
    name text NOT NULL,
    category public.item_category NOT NULL,
    quantity integer DEFAULT 0,
    low_stock_threshold integer,
    low_stock_length_ft numeric(10,2),
    wire_length_ft numeric(10,2),
    consumable_status public.consumable_status,
    wire_notes text,
    cost numeric(10,2),
    sale_price numeric(10,2),
    tags text[],
    image_url text,
    barcode text,
    group_name text,
    variant_label text,
    condition public.item_condition,
    is_ordered boolean DEFAULT false,
    low_stock_dismissed boolean DEFAULT false,
    source_item_id character varying,
    project_status public.project_status,
    sundry_tracking_mode public.sundry_tracking_mode DEFAULT 'status'::public.sundry_tracking_mode,
    sort_order integer DEFAULT 0 NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.locations (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    type text DEFAULT 'warehouse'::text NOT NULL,
    name text NOT NULL,
    slug text,
    icon_color text,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: mcp_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tokens (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    name text NOT NULL,
    token_hash text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    revoked_at timestamp without time zone,
    oauth_grant_id character varying
);


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id integer NOT NULL,
    conversation_id integer NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.messages_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.messages_id_seq OWNED BY public.messages.id;


--
-- Name: oauth_clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_clients (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    redirect_uris json NOT NULL,
    token_endpoint_auth_method text NOT NULL,
    secret_hash text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: oauth_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_codes (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    code_hash text NOT NULL,
    client_id character varying NOT NULL,
    user_id character varying NOT NULL,
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    scope text NOT NULL,
    resource text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    used_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: oauth_grants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_grants (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    client_id character varying NOT NULL,
    user_id character varying NOT NULL,
    access_token_id character varying NOT NULL,
    scope text NOT NULL,
    resource text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: oauth_refresh_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_refresh_tokens (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    token_hash text NOT NULL,
    grant_id character varying NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    used_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: project_deduction_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_deduction_flags (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_item_id text NOT NULL,
    kind text DEFAULT 'revert'::text NOT NULL,
    ledger_id character varying,
    source_event_id text NOT NULL,
    from_status text NOT NULL,
    to_status text NOT NULL,
    actor_name text DEFAULT ''::text NOT NULL,
    details json DEFAULT '{}'::json NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    resolved_at timestamp without time zone
);


--
-- Name: project_inventory_deductions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_inventory_deductions (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    project_item_id text NOT NULL,
    deduct_cycle integer DEFAULT 1 NOT NULL,
    project_id text DEFAULT ''::text NOT NULL,
    project_name text DEFAULT ''::text NOT NULL,
    item_name text DEFAULT ''::text NOT NULL,
    model_part_sku text DEFAULT ''::text NOT NULL,
    from_status text NOT NULL,
    to_status text NOT NULL,
    requested_qty integer NOT NULL,
    inventory_item_id character varying,
    qty_before integer,
    qty_after integer,
    result text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    actor_name text DEFAULT ''::text NOT NULL,
    source_event_id text DEFAULT ''::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    restored_qty integer,
    restored_at timestamp without time zone,
    restore_event_id text,
    restore_audit_id character varying,
    restore_event_ids json,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: project_item_inventory_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_item_inventory_links (
    project_item_id text NOT NULL,
    inventory_item_id character varying NOT NULL,
    set_by text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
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
-- Name: sms_approved_numbers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sms_approved_numbers (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    label text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: sms_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sms_logs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    message_id text,
    sender_phone text NOT NULL,
    message_body text,
    status text DEFAULT 'rejected'::text NOT NULL,
    rejection_reason text,
    parsed_intent json,
    result json,
    audit_log_id character varying,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    role public.user_role DEFAULT 'technician'::public.user_role NOT NULL,
    is_disabled boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    last_login_at timestamp without time zone,
    reset_token text,
    reset_token_expiry timestamp without time zone
);


--
-- Name: voice_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.voice_aliases (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    spoken_name text NOT NULL,
    canonical_name text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: conversations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations ALTER COLUMN id SET DEFAULT nextval('public.conversations_id_seq'::regclass);


--
-- Name: messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages ALTER COLUMN id SET DEFAULT nextval('public.messages_id_seq'::regclass);


--
-- Name: alert_outbox alert_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_outbox
    ADD CONSTRAINT alert_outbox_pkey PRIMARY KEY (flag_id);


--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);


--
-- Name: folder_groups folder_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_groups
    ADD CONSTRAINT folder_groups_pkey PRIMARY KEY (id);


--
-- Name: folder_sections folder_sections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_sections
    ADD CONSTRAINT folder_sections_pkey PRIMARY KEY (id);


--
-- Name: folders folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_pkey PRIMARY KEY (id);


--
-- Name: items items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_pkey PRIMARY KEY (id);


--
-- Name: locations locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);


--
-- Name: mcp_tokens mcp_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_pkey PRIMARY KEY (id);


--
-- Name: mcp_tokens mcp_tokens_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_token_hash_unique UNIQUE (token_hash);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: oauth_clients oauth_clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_clients
    ADD CONSTRAINT oauth_clients_pkey PRIMARY KEY (id);


--
-- Name: oauth_codes oauth_codes_code_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_code_hash_unique UNIQUE (code_hash);


--
-- Name: oauth_codes oauth_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_pkey PRIMARY KEY (id);


--
-- Name: oauth_grants oauth_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_pkey PRIMARY KEY (id);


--
-- Name: oauth_refresh_tokens oauth_refresh_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_tokens
    ADD CONSTRAINT oauth_refresh_tokens_pkey PRIMARY KEY (id);


--
-- Name: oauth_refresh_tokens oauth_refresh_tokens_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_tokens
    ADD CONSTRAINT oauth_refresh_tokens_token_hash_unique UNIQUE (token_hash);


--
-- Name: project_deduction_flags project_deduction_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_deduction_flags
    ADD CONSTRAINT project_deduction_flags_pkey PRIMARY KEY (id);


--
-- Name: project_deduction_flags project_deduction_flags_source_event_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_deduction_flags
    ADD CONSTRAINT project_deduction_flags_source_event_id_unique UNIQUE (source_event_id);


--
-- Name: project_inventory_deductions project_inventory_deductions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_inventory_deductions
    ADD CONSTRAINT project_inventory_deductions_pkey PRIMARY KEY (id);


--
-- Name: project_inventory_deductions project_inventory_deductions_restore_event_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_inventory_deductions
    ADD CONSTRAINT project_inventory_deductions_restore_event_id_unique UNIQUE (restore_event_id);


--
-- Name: project_item_inventory_links project_item_inventory_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_item_inventory_links
    ADD CONSTRAINT project_item_inventory_links_pkey PRIMARY KEY (project_item_id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (sid);


--
-- Name: sms_approved_numbers sms_approved_numbers_phone_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sms_approved_numbers
    ADD CONSTRAINT sms_approved_numbers_phone_unique UNIQUE (phone);


--
-- Name: sms_approved_numbers sms_approved_numbers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sms_approved_numbers
    ADD CONSTRAINT sms_approved_numbers_pkey PRIMARY KEY (id);


--
-- Name: sms_logs sms_logs_message_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sms_logs
    ADD CONSTRAINT sms_logs_message_id_unique UNIQUE (message_id);


--
-- Name: sms_logs sms_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sms_logs
    ADD CONSTRAINT sms_logs_pkey PRIMARY KEY (id);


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
-- Name: voice_aliases voice_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.voice_aliases
    ADD CONSTRAINT voice_aliases_pkey PRIMARY KEY (id);


--
-- Name: IDX_session_expire; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_session_expire" ON public.session USING btree (expire);


--
-- Name: idx_alert_outbox_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_alert_outbox_due ON public.alert_outbox USING btree (next_attempt_at) WHERE (status = ANY (ARRAY['queued'::text, 'sending'::text]));


--
-- Name: idx_folder_groups_folder_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_folder_groups_folder_name ON public.folder_groups USING btree (folder_id, name);


--
-- Name: idx_items_source_item_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_items_source_item_id ON public.items USING btree (source_item_id) WHERE (source_item_id IS NOT NULL);


--
-- Name: idx_project_deduction_flags_one_open_reserved_conflict; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_project_deduction_flags_one_open_reserved_conflict ON public.project_deduction_flags USING btree (project_item_id) WHERE ((kind = 'reserved_conflict'::text) AND (resolved_at IS NULL));


--
-- Name: idx_project_deduction_flags_one_open_revert; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_project_deduction_flags_one_open_revert ON public.project_deduction_flags USING btree (project_item_id) WHERE ((kind = 'revert'::text) AND (resolved_at IS NULL));


--
-- Name: idx_project_inventory_deductions_item_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_project_inventory_deductions_item_cycle ON public.project_inventory_deductions USING btree (project_item_id, deduct_cycle);


--
-- Name: audit_logs audit_logs_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: folder_groups folder_groups_folder_id_folders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_groups
    ADD CONSTRAINT folder_groups_folder_id_folders_id_fk FOREIGN KEY (folder_id) REFERENCES public.folders(id) ON DELETE CASCADE;


--
-- Name: folder_sections folder_sections_folder_id_folders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_sections
    ADD CONSTRAINT folder_sections_folder_id_folders_id_fk FOREIGN KEY (folder_id) REFERENCES public.folders(id) ON DELETE CASCADE;


--
-- Name: folders folders_location_id_locations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_location_id_locations_id_fk FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE CASCADE;


--
-- Name: items items_folder_id_folders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_folder_id_folders_id_fk FOREIGN KEY (folder_id) REFERENCES public.folders(id) ON DELETE CASCADE;


--
-- Name: items items_group_id_folder_groups_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_group_id_folder_groups_id_fk FOREIGN KEY (group_id) REFERENCES public.folder_groups(id) ON DELETE SET NULL;


--
-- Name: mcp_tokens mcp_tokens_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: messages messages_conversation_id_conversations_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_conversations_id_fk FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: oauth_codes oauth_codes_client_id_oauth_clients_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_client_id_oauth_clients_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_clients(id) ON DELETE CASCADE;


--
-- Name: oauth_codes oauth_codes_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_access_token_id_mcp_tokens_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_access_token_id_mcp_tokens_id_fk FOREIGN KEY (access_token_id) REFERENCES public.mcp_tokens(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_client_id_oauth_clients_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_client_id_oauth_clients_id_fk FOREIGN KEY (client_id) REFERENCES public.oauth_clients(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: oauth_refresh_tokens oauth_refresh_tokens_grant_id_oauth_grants_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_refresh_tokens
    ADD CONSTRAINT oauth_refresh_tokens_grant_id_oauth_grants_id_fk FOREIGN KEY (grant_id) REFERENCES public.oauth_grants(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


