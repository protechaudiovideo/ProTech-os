-- Keep the immutable render used at issue, even if the live drawing is replaced.
-- Multiple markers on the same sheet may refer to the same photo.
CREATE TABLE "layout"."plan_photos" (
  "plan_id" uuid NOT NULL REFERENCES "layout"."plans" ("id") ON DELETE CASCADE,
  "photo_id" uuid NOT NULL REFERENCES "core"."photos" ("id") ON DELETE CASCADE,
  "original_file_id" uuid NOT NULL REFERENCES "core"."files" ("id") ON DELETE RESTRICT,
  "annotated_file_id" uuid REFERENCES "core"."files" ("id") ON DELETE RESTRICT,
  PRIMARY KEY ("plan_id", "photo_id")
);
--> statement-breakpoint
CREATE INDEX "plan_photos_annotated_idx" ON "layout"."plan_photos" ("annotated_file_id");
--> statement-breakpoint
CREATE INDEX "plan_photos_original_idx" ON "layout"."plan_photos" ("original_file_id");
