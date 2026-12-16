CREATE SCHEMA "origin";
--> statement-breakpoint
CREATE TABLE "origin"."amplifier_specs" (
	"id" serial PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"manufacturer" text DEFAULT 'Origin Acoustics' NOT NULL,
	"series" text DEFAULT '' NOT NULL,
	"form_factor" text,
	"channels_raw" text,
	"low_z_channels" integer DEFAULT 0 NOT NULL,
	"hi_z_channels" integer DEFAULT 0 NOT NULL,
	"dante" boolean DEFAULT false NOT NULL,
	"price" real,
	"dante_base_model" text,
	"output_power_2ohm" text,
	"output_power_4ohm" text,
	"output_power_8ohm" text,
	"output_power_hiz" text,
	"watts_per_channel_2ohm" integer,
	"watts_per_channel_4ohm" integer,
	"watts_per_channel_8ohm" integer,
	"watts_per_channel_hiz" integer,
	"btl_watts_4ohm" integer,
	"btl_watts_8ohm" integer,
	"btl_watts_hiz_70v" integer,
	"btl_watts_hiz_100v" integer,
	"total_system_power" integer,
	"power_consumption" integer,
	"output_circuitry" text,
	"thd" text,
	"snr" text,
	"frequency_response" text,
	"protection" text,
	"operating_voltage" text,
	"operating_temp" text,
	"dimensions" text,
	"weight" text,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "amplifier_specs_model_unique" UNIQUE("model")
);
--> statement-breakpoint
CREATE TABLE "origin"."datasheets" (
	"id" serial PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"extracted_data" jsonb,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "origin"."saved_configs" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"user_id" uuid NOT NULL,
	"share_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_configs_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
CREATE TABLE "origin"."speaker_specs" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"manufacturer" text DEFAULT 'Origin Acoustics' NOT NULL,
	"series" text DEFAULT '' NOT NULL,
	"category" text DEFAULT '' NOT NULL,
	"power_raw" text,
	"power_watts" integer,
	"impedance_raw" text,
	"impedance_ohms" real,
	"has_low_z" boolean DEFAULT true NOT NULL,
	"has_hi_z" boolean DEFAULT false NOT NULL,
	"hi_z_taps" jsonb DEFAULT '[]'::jsonb,
	"is_subwoofer" boolean DEFAULT false NOT NULL,
	"sensitivity" text,
	"frequency_response" text,
	"speaker_type" text,
	"woofer" text,
	"tweeter" text,
	"mounting" text,
	"outdoor" text,
	"cutout" text,
	"mounting_depth" text,
	"dimensions" text,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "origin"."saved_configs" ADD CONSTRAINT "saved_configs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;