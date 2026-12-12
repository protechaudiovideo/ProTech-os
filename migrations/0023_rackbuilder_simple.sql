ALTER TABLE "rackbuilder"."projects" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_standards" ADD COLUMN "heavy_threshold_lb" double precision DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "rackbuilder"."projects" ADD CONSTRAINT "projects_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rackbuilder_projects_core_project_idx" ON "rackbuilder"."projects" USING btree ("core_project_id");