-- Rack Builder source schema: the app's Drizzle schema files (lib/db/src/schema, Replit snapshot) applied with its
-- own drizzle-kit push (lib/db), then pg_dump --schema-only --no-owner. Made from the schema files only.
-- See docs/datamove.md "Fixture recipe".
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
-- Name: ai_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_usage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    kind text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: artwork_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.artwork_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    device_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    request_key uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    accepted boolean DEFAULT false NOT NULL,
    error text,
    output_asset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    size integer NOT NULL,
    content_type text NOT NULL,
    object_path text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    source_url text,
    shared boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: change_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.change_notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    rack_id uuid NOT NULL,
    version integer NOT NULL,
    approved_version integer NOT NULL,
    actor_id uuid NOT NULL,
    actor_email text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    read_at timestamp with time zone
);


--
-- Name: device_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    device_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    source_url text NOT NULL,
    checked_at timestamp with time zone NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    verified boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: device_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    ru double precision NOT NULL,
    notes text,
    status text DEFAULT 'open'::text NOT NULL,
    device_id uuid,
    resolution_notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.devices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    manufacturer text NOT NULL,
    model text NOT NULL,
    category text NOT NULL,
    ru double precision,
    width text,
    depth_in double precision,
    weight_lb double precision,
    watts double precision,
    btu_override double precision,
    poe_draw_w double precision,
    poe_budget_w double precision,
    network_ports integer,
    power_capacity_w double precision,
    outlet_count integer,
    rack_mountable boolean,
    required_rack_kit text,
    msrp double precision,
    dealer_cost double precision,
    product_url text,
    artwork_url text,
    artwork_provenance text,
    notes text,
    verified boolean DEFAULT false NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: dtools_cloud_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dtools_cloud_imports (
    import_id uuid NOT NULL,
    project_id uuid NOT NULL,
    cloud_project_id uuid NOT NULL,
    fingerprint text NOT NULL,
    modified_date text
);


--
-- Name: favorites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.favorites (
    user_id uuid NOT NULL,
    device_id uuid NOT NULL
);


--
-- Name: project_racks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_racks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    current_version integer DEFAULT 1 NOT NULL,
    approved_version integer
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    name text NOT NULL,
    client_name text NOT NULL,
    job_address text NOT NULL,
    dtools_project_number text,
    notes text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'preliminary'::text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: proposal_import_comparisons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proposal_import_comparisons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_import_id uuid NOT NULL,
    candidate_import_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decisions jsonb,
    confirmed_rows jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: proposal_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proposal_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    project_id uuid NOT NULL,
    asset_id uuid,
    rows jsonb NOT NULL,
    headers jsonb DEFAULT '[]'::jsonb NOT NULL,
    warnings jsonb NOT NULL,
    plan_revision integer DEFAULT 0 NOT NULL,
    doc jsonb,
    unplaced jsonb DEFAULT '[]'::jsonb NOT NULL,
    snapshots jsonb,
    rack_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: proposal_mapping_presets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proposal_mapping_presets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    mapping jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rack_layout_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rack_layout_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    project_id uuid,
    rack_id uuid,
    base_version integer,
    source_version_id uuid,
    source_snapshots jsonb DEFAULT '[]'::jsonb NOT NULL,
    doc jsonb NOT NULL,
    unplaced jsonb NOT NULL,
    source text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    accepted_at timestamp with time zone
);


--
-- Name: rack_standards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rack_standards (
    id uuid NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    ventilation_gap_u integer DEFAULT 1 NOT NULL,
    reserved_u jsonb DEFAULT '[]'::jsonb NOT NULL,
    group_order jsonb DEFAULT '[]'::jsonb NOT NULL,
    heavy_low boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rack_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rack_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    doc jsonb NOT NULL,
    device_snapshots jsonb,
    created_by_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rack_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rack_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rack_id uuid NOT NULL,
    version integer NOT NULL,
    doc jsonb NOT NULL,
    device_snapshots jsonb NOT NULL,
    totals jsonb NOT NULL,
    findings jsonb NOT NULL,
    unverified_draft boolean NOT NULL,
    source text DEFAULT 'person'::text NOT NULL,
    actor_id uuid NOT NULL,
    actor_email text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_at timestamp with time zone,
    approved_by_id uuid
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clerk_id text NOT NULL,
    email text NOT NULL,
    role text DEFAULT 'team'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ai_usage ai_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage
    ADD CONSTRAINT ai_usage_pkey PRIMARY KEY (id);


--
-- Name: artwork_jobs artwork_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.artwork_jobs
    ADD CONSTRAINT artwork_jobs_pkey PRIMARY KEY (id);


--
-- Name: assets assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);


--
-- Name: change_notifications change_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_notifications
    ADD CONSTRAINT change_notifications_pkey PRIMARY KEY (id);


--
-- Name: device_evidence device_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_evidence
    ADD CONSTRAINT device_evidence_pkey PRIMARY KEY (id);


--
-- Name: device_requests device_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_requests
    ADD CONSTRAINT device_requests_pkey PRIMARY KEY (id);


--
-- Name: devices devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.devices
    ADD CONSTRAINT devices_pkey PRIMARY KEY (id);


--
-- Name: dtools_cloud_imports dtools_cloud_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_cloud_imports
    ADD CONSTRAINT dtools_cloud_imports_pkey PRIMARY KEY (import_id);


--
-- Name: project_racks project_racks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_racks
    ADD CONSTRAINT project_racks_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: proposal_import_comparisons proposal_import_comparisons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_import_comparisons
    ADD CONSTRAINT proposal_import_comparisons_pkey PRIMARY KEY (id);


--
-- Name: proposal_imports proposal_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_imports
    ADD CONSTRAINT proposal_imports_pkey PRIMARY KEY (id);


--
-- Name: proposal_mapping_presets proposal_mapping_presets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_mapping_presets
    ADD CONSTRAINT proposal_mapping_presets_pkey PRIMARY KEY (id);


--
-- Name: rack_layout_plans rack_layout_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_layout_plans
    ADD CONSTRAINT rack_layout_plans_pkey PRIMARY KEY (id);


--
-- Name: rack_standards rack_standards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_standards
    ADD CONSTRAINT rack_standards_pkey PRIMARY KEY (id);


--
-- Name: rack_templates rack_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_templates
    ADD CONSTRAINT rack_templates_pkey PRIMARY KEY (id);


--
-- Name: rack_versions rack_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_versions
    ADD CONSTRAINT rack_versions_pkey PRIMARY KEY (id);


--
-- Name: users users_clerk_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_clerk_id_unique UNIQUE (clerk_id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: artwork_job_request_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX artwork_job_request_owner ON public.artwork_jobs USING btree (owner_id, request_key);


--
-- Name: devices_manufacturer_model_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX devices_manufacturer_model_unique ON public.devices USING btree (manufacturer, model);


--
-- Name: dtools_cloud_revision_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX dtools_cloud_revision_unique ON public.dtools_cloud_imports USING btree (project_id, cloud_project_id, fingerprint);


--
-- Name: favorites_user_device_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX favorites_user_device_unique ON public.favorites USING btree (user_id, device_id);


--
-- Name: proposal_import_asset_project_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX proposal_import_asset_project_owner ON public.proposal_imports USING btree (asset_id, project_id, owner_id);


--
-- Name: proposal_import_comparisons_candidate; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX proposal_import_comparisons_candidate ON public.proposal_import_comparisons USING btree (candidate_import_id);


--
-- Name: proposal_mapping_presets_owner_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX proposal_mapping_presets_owner_name ON public.proposal_mapping_presets USING btree (owner_id, name);


--
-- Name: rack_versions_rack_version_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX rack_versions_rack_version_unique ON public.rack_versions USING btree (rack_id, version);


--
-- Name: ai_usage ai_usage_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage
    ADD CONSTRAINT ai_usage_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: artwork_jobs artwork_jobs_asset_id_assets_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.artwork_jobs
    ADD CONSTRAINT artwork_jobs_asset_id_assets_id_fk FOREIGN KEY (asset_id) REFERENCES public.assets(id);


--
-- Name: artwork_jobs artwork_jobs_device_id_devices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.artwork_jobs
    ADD CONSTRAINT artwork_jobs_device_id_devices_id_fk FOREIGN KEY (device_id) REFERENCES public.devices(id);


--
-- Name: artwork_jobs artwork_jobs_output_asset_id_assets_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.artwork_jobs
    ADD CONSTRAINT artwork_jobs_output_asset_id_assets_id_fk FOREIGN KEY (output_asset_id) REFERENCES public.assets(id);


--
-- Name: artwork_jobs artwork_jobs_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.artwork_jobs
    ADD CONSTRAINT artwork_jobs_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: assets assets_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: change_notifications change_notifications_actor_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_notifications
    ADD CONSTRAINT change_notifications_actor_id_users_id_fk FOREIGN KEY (actor_id) REFERENCES public.users(id);


--
-- Name: change_notifications change_notifications_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_notifications
    ADD CONSTRAINT change_notifications_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id);


--
-- Name: change_notifications change_notifications_rack_id_project_racks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.change_notifications
    ADD CONSTRAINT change_notifications_rack_id_project_racks_id_fk FOREIGN KEY (rack_id) REFERENCES public.project_racks(id);


--
-- Name: device_evidence device_evidence_actor_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_evidence
    ADD CONSTRAINT device_evidence_actor_id_users_id_fk FOREIGN KEY (actor_id) REFERENCES public.users(id);


--
-- Name: device_evidence device_evidence_device_id_devices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_evidence
    ADD CONSTRAINT device_evidence_device_id_devices_id_fk FOREIGN KEY (device_id) REFERENCES public.devices(id);


--
-- Name: device_requests device_requests_device_id_devices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_requests
    ADD CONSTRAINT device_requests_device_id_devices_id_fk FOREIGN KEY (device_id) REFERENCES public.devices(id);


--
-- Name: device_requests device_requests_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_requests
    ADD CONSTRAINT device_requests_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: dtools_cloud_imports dtools_cloud_imports_import_id_proposal_imports_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_cloud_imports
    ADD CONSTRAINT dtools_cloud_imports_import_id_proposal_imports_id_fk FOREIGN KEY (import_id) REFERENCES public.proposal_imports(id);


--
-- Name: dtools_cloud_imports dtools_cloud_imports_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dtools_cloud_imports
    ADD CONSTRAINT dtools_cloud_imports_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id);


--
-- Name: favorites favorites_device_id_devices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT favorites_device_id_devices_id_fk FOREIGN KEY (device_id) REFERENCES public.devices(id) ON DELETE CASCADE;


--
-- Name: favorites favorites_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.favorites
    ADD CONSTRAINT favorites_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: project_racks project_racks_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_racks
    ADD CONSTRAINT project_racks_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id);


--
-- Name: proposal_import_comparisons proposal_import_comparisons_candidate_import_id_proposal_import; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_import_comparisons
    ADD CONSTRAINT proposal_import_comparisons_candidate_import_id_proposal_import FOREIGN KEY (candidate_import_id) REFERENCES public.proposal_imports(id);


--
-- Name: proposal_import_comparisons proposal_import_comparisons_source_import_id_proposal_imports_i; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_import_comparisons
    ADD CONSTRAINT proposal_import_comparisons_source_import_id_proposal_imports_i FOREIGN KEY (source_import_id) REFERENCES public.proposal_imports(id);


--
-- Name: proposal_imports proposal_imports_asset_id_assets_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_imports
    ADD CONSTRAINT proposal_imports_asset_id_assets_id_fk FOREIGN KEY (asset_id) REFERENCES public.assets(id);


--
-- Name: proposal_imports proposal_imports_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_imports
    ADD CONSTRAINT proposal_imports_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: proposal_imports proposal_imports_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_imports
    ADD CONSTRAINT proposal_imports_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id);


--
-- Name: proposal_imports proposal_imports_rack_id_project_racks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_imports
    ADD CONSTRAINT proposal_imports_rack_id_project_racks_id_fk FOREIGN KEY (rack_id) REFERENCES public.project_racks(id);


--
-- Name: proposal_mapping_presets proposal_mapping_presets_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_mapping_presets
    ADD CONSTRAINT proposal_mapping_presets_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: rack_layout_plans rack_layout_plans_owner_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_layout_plans
    ADD CONSTRAINT rack_layout_plans_owner_id_users_id_fk FOREIGN KEY (owner_id) REFERENCES public.users(id);


--
-- Name: rack_layout_plans rack_layout_plans_project_id_projects_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_layout_plans
    ADD CONSTRAINT rack_layout_plans_project_id_projects_id_fk FOREIGN KEY (project_id) REFERENCES public.projects(id);


--
-- Name: rack_layout_plans rack_layout_plans_rack_id_project_racks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_layout_plans
    ADD CONSTRAINT rack_layout_plans_rack_id_project_racks_id_fk FOREIGN KEY (rack_id) REFERENCES public.project_racks(id);


--
-- Name: rack_layout_plans rack_layout_plans_source_version_id_rack_versions_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_layout_plans
    ADD CONSTRAINT rack_layout_plans_source_version_id_rack_versions_id_fk FOREIGN KEY (source_version_id) REFERENCES public.rack_versions(id);


--
-- Name: rack_templates rack_templates_created_by_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_templates
    ADD CONSTRAINT rack_templates_created_by_id_users_id_fk FOREIGN KEY (created_by_id) REFERENCES public.users(id);


--
-- Name: rack_versions rack_versions_actor_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_versions
    ADD CONSTRAINT rack_versions_actor_id_users_id_fk FOREIGN KEY (actor_id) REFERENCES public.users(id);


--
-- Name: rack_versions rack_versions_approved_by_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_versions
    ADD CONSTRAINT rack_versions_approved_by_id_users_id_fk FOREIGN KEY (approved_by_id) REFERENCES public.users(id);


--
-- Name: rack_versions rack_versions_rack_id_project_racks_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rack_versions
    ADD CONSTRAINT rack_versions_rack_id_project_racks_id_fk FOREIGN KEY (rack_id) REFERENCES public.project_racks(id);


--
-- PostgreSQL database dump complete
--


