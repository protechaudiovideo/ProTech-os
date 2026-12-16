-- ProTrack source schema: the app's Drizzle schema (shared/schema.ts, Replit snapshot) applied with its own
-- drizzle-kit push (its sessions table is part of that schema; connect-pg-simple runs with createTableIfMissing off),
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
    id character varying DEFAULT 'default'::character varying NOT NULL,
    slack_notifications_enabled boolean DEFAULT true,
    slack_out_for_delivery_notifications boolean DEFAULT true,
    slack_delivered_notifications boolean DEFAULT true,
    slack_pickup_notifications boolean DEFAULT true,
    slack_archive_notifications boolean DEFAULT true,
    slack_photo_notifications boolean DEFAULT true,
    slack_processed_notifications boolean DEFAULT true,
    slack_new_package_notifications boolean DEFAULT true,
    photo_required_for_processing boolean DEFAULT true,
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    action character varying NOT NULL,
    entity_type character varying NOT NULL,
    entity_id character varying,
    details text,
    ip_address character varying,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: labels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.labels (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    name character varying NOT NULL,
    color character varying DEFAULT '#6366f1'::character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: mcp_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_activity (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    credential_id character varying,
    user_id character varying,
    tool character varying(80) NOT NULL,
    outcome character varying(24) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_credentials (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    name character varying(80) NOT NULL,
    token_hash character varying(64) NOT NULL,
    prefix character varying(16) NOT NULL,
    scopes text[] NOT NULL,
    expires_at timestamp without time zone,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    last_used_at timestamp without time zone,
    rate_window timestamp without time zone DEFAULT now() NOT NULL,
    rate_count integer DEFAULT 0 NOT NULL
);


--
-- Name: package_labels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_labels (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    package_id character varying NOT NULL,
    label_id character varying NOT NULL
);


--
-- Name: packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.packages (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    tracking_number character varying NOT NULL,
    carrier character varying NOT NULL,
    name character varying,
    description text,
    status character varying DEFAULT 'pending'::character varying NOT NULL,
    estimated_delivery timestamp without time zone,
    actual_delivery timestamp without time zone,
    current_location character varying,
    from_email boolean DEFAULT false,
    email_subject character varying,
    amazon_tracking_url text,
    po_number character varying,
    delivery_location character varying,
    name_manually_edited boolean DEFAULT false,
    photos text[] DEFAULT '{}'::text[],
    is_archived boolean DEFAULT false,
    processed_location character varying,
    processed_by character varying,
    last_updated timestamp without time zone DEFAULT now(),
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    created_at timestamp without time zone DEFAULT now()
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
-- Name: tracking_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tracking_events (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    package_id character varying NOT NULL,
    status character varying NOT NULL,
    location character varying,
    latitude character varying,
    longitude character varying,
    description text,
    "timestamp" timestamp without time zone DEFAULT now() NOT NULL,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: unassigned_photos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unassigned_photos (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying NOT NULL,
    photo_url text NOT NULL,
    notes text,
    created_at timestamp without time zone DEFAULT now()
);


--
-- Name: unifi_automation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unifi_automation (
    key character varying DEFAULT 'global'::character varying NOT NULL,
    owner_user_id character varying,
    enabled boolean DEFAULT false NOT NULL,
    generation integer DEFAULT 0 NOT NULL,
    lease_token character varying,
    lease_expires_at timestamp without time zone,
    retry_after timestamp without time zone,
    last_success_at timestamp without time zone,
    error_code character varying,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT unifi_automation_singleton CHECK (((key)::text = 'global'::text))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id character varying DEFAULT gen_random_uuid() NOT NULL,
    email character varying,
    password_hash text,
    first_name character varying,
    last_name character varying,
    profile_image_url character varying,
    role character varying DEFAULT 'technician'::character varying,
    email_scan_enabled boolean DEFAULT false,
    email_scan_interval character varying DEFAULT 'manual'::character varying,
    last_email_scan timestamp without time zone,
    gmail_access_token text,
    gmail_refresh_token text,
    gmail_token_expiry timestamp without time zone,
    gmail_email character varying,
    amazon_session_cookies text,
    amazon_email character varying,
    amazon_connected boolean DEFAULT false,
    last_amazon_sync timestamp without time zone,
    amazon_sync_enabled boolean DEFAULT false,
    unifi_session_cookies text,
    unifi_connected boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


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
-- Name: labels labels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_pkey PRIMARY KEY (id);


--
-- Name: mcp_activity mcp_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_activity
    ADD CONSTRAINT mcp_activity_pkey PRIMARY KEY (id);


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
-- Name: package_labels package_labels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_labels
    ADD CONSTRAINT package_labels_pkey PRIMARY KEY (id);


--
-- Name: packages packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_pkey PRIMARY KEY (id);


--
-- Name: push_subscriptions push_subscriptions_endpoint_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_unique UNIQUE (endpoint);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (sid);


--
-- Name: tracking_events tracking_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tracking_events
    ADD CONSTRAINT tracking_events_pkey PRIMARY KEY (id);


--
-- Name: unassigned_photos unassigned_photos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unassigned_photos
    ADD CONSTRAINT unassigned_photos_pkey PRIMARY KEY (id);


--
-- Name: unifi_automation unifi_automation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unifi_automation
    ADD CONSTRAINT unifi_automation_pkey PRIMARY KEY (key);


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
-- Name: IDX_audit_logs_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_audit_logs_created" ON public.audit_logs USING btree (created_at);


--
-- Name: IDX_audit_logs_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_audit_logs_user" ON public.audit_logs USING btree (user_id);


--
-- Name: IDX_session_expire; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_session_expire" ON public.sessions USING btree (expire);


--
-- Name: mcp_activity_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_activity_created ON public.mcp_activity USING btree (created_at);


--
-- Name: audit_logs audit_logs_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: labels labels_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: mcp_activity mcp_activity_credential_id_mcp_credentials_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_activity
    ADD CONSTRAINT mcp_activity_credential_id_mcp_credentials_id_fk FOREIGN KEY (credential_id) REFERENCES public.mcp_credentials(id) ON DELETE SET NULL;


--
-- Name: mcp_activity mcp_activity_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_activity
    ADD CONSTRAINT mcp_activity_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: mcp_credentials mcp_credentials_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_credentials
    ADD CONSTRAINT mcp_credentials_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: package_labels package_labels_label_id_labels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_labels
    ADD CONSTRAINT package_labels_label_id_labels_id_fk FOREIGN KEY (label_id) REFERENCES public.labels(id) ON DELETE CASCADE;


--
-- Name: package_labels package_labels_package_id_packages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_labels
    ADD CONSTRAINT package_labels_package_id_packages_id_fk FOREIGN KEY (package_id) REFERENCES public.packages(id) ON DELETE CASCADE;


--
-- Name: packages packages_processed_by_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_processed_by_users_id_fk FOREIGN KEY (processed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: packages packages_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: push_subscriptions push_subscriptions_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: tracking_events tracking_events_package_id_packages_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tracking_events
    ADD CONSTRAINT tracking_events_package_id_packages_id_fk FOREIGN KEY (package_id) REFERENCES public.packages(id) ON DELETE CASCADE;


--
-- Name: unassigned_photos unassigned_photos_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unassigned_photos
    ADD CONSTRAINT unassigned_photos_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: unifi_automation unifi_automation_owner_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unifi_automation
    ADD CONSTRAINT unifi_automation_owner_user_id_users_id_fk FOREIGN KEY (owner_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--


