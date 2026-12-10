-- Auto SMS source schema: the app's Drizzle schema (shared/schema.ts, Replit snapshot) applied with its own
-- drizzle-kit push, then pg_dump --schema-only --no-owner. The app has no session table (connect-pg-simple is
-- listed in package.json but never used). See docs/datamove.md "Fixture recipe".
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
-- Name: event_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.event_status AS ENUM (
    'pending',
    'ready',
    'scheduled',
    'sent',
    'confirmed',
    'reschedule_requested',
    'missing_phone',
    'unknown_type',
    'opted_out',
    'skipped',
    'error'
);


--
-- Name: event_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.event_type AS ENUM (
    'consultation',
    'meeting',
    'project',
    'service_call',
    'unknown'
);


--
-- Name: message_direction; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.message_direction AS ENUM (
    'outbound',
    'inbound'
);


--
-- Name: message_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.message_status AS ENUM (
    'queued',
    'sent',
    'delivered',
    'failed',
    'dry_run'
);


--
-- Name: reply_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.reply_type AS ENUM (
    'yes',
    'no',
    'stop',
    'unknown'
);


--
-- Name: send_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.send_mode AS ENUM (
    'auto',
    'manual_approval',
    'dry_run'
);


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    calendar_event_id text,
    raw_title text NOT NULL,
    raw_description text,
    raw_location text,
    first_name text,
    last_name text,
    full_name text,
    phone text,
    phone_normalized text,
    event_type public.event_type DEFAULT 'unknown'::public.event_type NOT NULL,
    event_start timestamp without time zone NOT NULL,
    event_end timestamp without time zone,
    status public.event_status DEFAULT 'pending'::public.event_status NOT NULL,
    template_override_id character varying,
    notes text,
    address text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: inbound_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbound_messages (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    body text NOT NULL,
    reply_type public.reply_type,
    matched_event_id character varying,
    matched_message_id character varying,
    processed boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    event_id character varying,
    template_id character varying,
    phone text NOT NULL,
    direction public.message_direction NOT NULL,
    body text NOT NULL,
    status public.message_status DEFAULT 'queued'::public.message_status NOT NULL,
    provider_message_id text,
    error_details text,
    send_offset text,
    dedupe_key text,
    scheduled_at timestamp without time zone,
    sent_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: opt_outs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.opt_outs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    reason text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: scheduling_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduling_rules (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    event_type public.event_type NOT NULL,
    offset_hours integer NOT NULL,
    offset_minutes integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    template_id character varying
);


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    company_name text DEFAULT 'ProTech Audio & Video'::text NOT NULL,
    sender_name text DEFAULT 'Ben'::text NOT NULL,
    default_timezone text DEFAULT 'America/New_York'::text NOT NULL,
    clicksend_username text,
    clicksend_api_key text,
    clicksend_from_number text,
    global_send_enabled boolean DEFAULT false NOT NULL,
    send_mode public.send_mode DEFAULT 'dry_run'::public.send_mode NOT NULL,
    quiet_hours_start integer DEFAULT 21 NOT NULL,
    quiet_hours_end integer DEFAULT 8 NOT NULL,
    calendar_sync_enabled boolean DEFAULT false NOT NULL,
    calendar_ids text[],
    calendar_filters text[],
    calendar_filter_mode text DEFAULT 'include'::text NOT NULL,
    sync_window_days integer DEFAULT 14 NOT NULL,
    job_interval_minutes integer DEFAULT 10 NOT NULL,
    last_sync_at timestamp without time zone,
    slack_webhook_url text
);


--
-- Name: templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.templates (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    event_type public.event_type NOT NULL,
    body text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    is_reply_template boolean DEFAULT false NOT NULL,
    reply_type public.reply_type,
    priority integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: inbound_messages inbound_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_messages
    ADD CONSTRAINT inbound_messages_pkey PRIMARY KEY (id);


--
-- Name: messages messages_dedupe_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_dedupe_key_unique UNIQUE (dedupe_key);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: opt_outs opt_outs_phone_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.opt_outs
    ADD CONSTRAINT opt_outs_phone_unique UNIQUE (phone);


--
-- Name: opt_outs opt_outs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.opt_outs
    ADD CONSTRAINT opt_outs_pkey PRIMARY KEY (id);


--
-- Name: scheduling_rules scheduling_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduling_rules
    ADD CONSTRAINT scheduling_rules_pkey PRIMARY KEY (id);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (id);


--
-- Name: templates templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.templates
    ADD CONSTRAINT templates_pkey PRIMARY KEY (id);


--
-- Name: events events_template_override_id_templates_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_template_override_id_templates_id_fk FOREIGN KEY (template_override_id) REFERENCES public.templates(id);


--
-- Name: inbound_messages inbound_messages_matched_event_id_events_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_messages
    ADD CONSTRAINT inbound_messages_matched_event_id_events_id_fk FOREIGN KEY (matched_event_id) REFERENCES public.events(id);


--
-- Name: inbound_messages inbound_messages_matched_message_id_messages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_messages
    ADD CONSTRAINT inbound_messages_matched_message_id_messages_id_fk FOREIGN KEY (matched_message_id) REFERENCES public.messages(id);


--
-- Name: messages messages_event_id_events_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_event_id_events_id_fk FOREIGN KEY (event_id) REFERENCES public.events(id);


--
-- Name: messages messages_template_id_templates_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_template_id_templates_id_fk FOREIGN KEY (template_id) REFERENCES public.templates(id);


--
-- Name: scheduling_rules scheduling_rules_template_id_templates_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduling_rules
    ADD CONSTRAINT scheduling_rules_template_id_templates_id_fk FOREIGN KEY (template_id) REFERENCES public.templates(id);


--
-- PostgreSQL database dump complete
--


