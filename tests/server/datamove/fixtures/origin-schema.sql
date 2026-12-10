-- Origin Calculator source schema: the app's Drizzle schema (lib/db/src/schema, Replit snapshot) applied
-- with its own drizzle-kit push, plus connect-pg-simple's session table (table.sql), then
-- pg_dump --schema-only --no-owner. See docs/datamove.md "Fixture recipe".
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
-- Name: amplifier_specs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.amplifier_specs (
    id integer NOT NULL,
    model text NOT NULL,
    manufacturer text DEFAULT 'Origin Acoustics'::text NOT NULL,
    series text DEFAULT ''::text NOT NULL,
    form_factor text,
    channels_raw text,
    low_z_channels integer DEFAULT 0 NOT NULL,
    hi_z_channels integer DEFAULT 0 NOT NULL,
    dante boolean DEFAULT false NOT NULL,
    price real,
    dante_base_model text,
    output_power_2ohm text,
    output_power_4ohm text,
    output_power_8ohm text,
    output_power_hiz text,
    watts_per_channel_2ohm integer,
    watts_per_channel_4ohm integer,
    watts_per_channel_8ohm integer,
    watts_per_channel_hiz integer,
    btl_watts_4ohm integer,
    btl_watts_8ohm integer,
    btl_watts_hiz_70v integer,
    btl_watts_hiz_100v integer,
    total_system_power integer,
    power_consumption integer,
    output_circuitry text,
    thd text,
    snr text,
    frequency_response text,
    protection text,
    operating_voltage text,
    operating_temp text,
    dimensions text,
    weight text,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: amplifier_specs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.amplifier_specs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: amplifier_specs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.amplifier_specs_id_seq OWNED BY public.amplifier_specs.id;


--
-- Name: datasheets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.datasheets (
    id integer NOT NULL,
    filename text NOT NULL,
    type text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    extracted_data jsonb,
    error text,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: datasheets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.datasheets_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: datasheets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.datasheets_id_seq OWNED BY public.datasheets.id;


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    id integer NOT NULL,
    email text NOT NULL,
    token text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used text DEFAULT 'false'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: password_reset_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.password_reset_tokens_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: password_reset_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.password_reset_tokens_id_seq OWNED BY public.password_reset_tokens.id;


--
-- Name: role_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.role_permissions (
    id integer NOT NULL,
    role text NOT NULL,
    permissions jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: role_permissions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.role_permissions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: role_permissions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.role_permissions_id_seq OWNED BY public.role_permissions.id;


--
-- Name: saved_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.saved_configs (
    id integer NOT NULL,
    name text NOT NULL,
    config jsonb NOT NULL,
    user_id integer NOT NULL,
    share_token text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: saved_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.saved_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: saved_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.saved_configs_id_seq OWNED BY public.saved_configs.id;


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    sid character varying NOT NULL,
    sess json NOT NULL,
    expire timestamp(6) without time zone NOT NULL
);


--
-- Name: speaker_specs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.speaker_specs (
    id integer NOT NULL,
    name text NOT NULL,
    manufacturer text DEFAULT 'Origin Acoustics'::text NOT NULL,
    series text DEFAULT ''::text NOT NULL,
    category text DEFAULT ''::text NOT NULL,
    power_raw text,
    power_watts integer,
    impedance_raw text,
    impedance_ohms real,
    has_low_z boolean DEFAULT true NOT NULL,
    has_hi_z boolean DEFAULT false NOT NULL,
    hi_z_taps jsonb DEFAULT '[]'::jsonb,
    is_subwoofer boolean DEFAULT false NOT NULL,
    sensitivity text,
    frequency_response text,
    speaker_type text,
    woofer text,
    tweeter text,
    mounting text,
    outdoor text,
    cutout text,
    mounting_depth text,
    dimensions text,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: speaker_specs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.speaker_specs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: speaker_specs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.speaker_specs_id_seq OWNED BY public.speaker_specs.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id integer NOT NULL,
    email text NOT NULL,
    first_name text NOT NULL,
    last_name text NOT NULL,
    password_hash text NOT NULL,
    role text DEFAULT 'dealer'::text NOT NULL,
    username text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: amplifier_specs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amplifier_specs ALTER COLUMN id SET DEFAULT nextval('public.amplifier_specs_id_seq'::regclass);


--
-- Name: datasheets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.datasheets ALTER COLUMN id SET DEFAULT nextval('public.datasheets_id_seq'::regclass);


--
-- Name: password_reset_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens ALTER COLUMN id SET DEFAULT nextval('public.password_reset_tokens_id_seq'::regclass);


--
-- Name: role_permissions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_permissions ALTER COLUMN id SET DEFAULT nextval('public.role_permissions_id_seq'::regclass);


--
-- Name: saved_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_configs ALTER COLUMN id SET DEFAULT nextval('public.saved_configs_id_seq'::regclass);


--
-- Name: speaker_specs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.speaker_specs ALTER COLUMN id SET DEFAULT nextval('public.speaker_specs_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: amplifier_specs amplifier_specs_model_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amplifier_specs
    ADD CONSTRAINT amplifier_specs_model_unique UNIQUE (model);


--
-- Name: amplifier_specs amplifier_specs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.amplifier_specs
    ADD CONSTRAINT amplifier_specs_pkey PRIMARY KEY (id);


--
-- Name: datasheets datasheets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.datasheets
    ADD CONSTRAINT datasheets_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_unique UNIQUE (token);


--
-- Name: role_permissions role_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_pkey PRIMARY KEY (id);


--
-- Name: role_permissions role_permissions_role_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_role_unique UNIQUE (role);


--
-- Name: saved_configs saved_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_configs
    ADD CONSTRAINT saved_configs_pkey PRIMARY KEY (id);


--
-- Name: saved_configs saved_configs_share_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_configs
    ADD CONSTRAINT saved_configs_share_token_unique UNIQUE (share_token);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (sid);


--
-- Name: speaker_specs speaker_specs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.speaker_specs
    ADD CONSTRAINT speaker_specs_pkey PRIMARY KEY (id);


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

CREATE INDEX "IDX_session_expire" ON public.session USING btree (expire);


--
-- Name: saved_configs saved_configs_user_id_users_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_configs
    ADD CONSTRAINT saved_configs_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


