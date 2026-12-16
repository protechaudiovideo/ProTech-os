-- D-Tools' "Revisions" opportunity stage (Ben, Dec 13: opportunities should sort the way D-Tools does).
ALTER TABLE proposals.opportunities DROP CONSTRAINT IF EXISTS opportunities_stage_check;--> statement-breakpoint
ALTER TABLE proposals.opportunities ADD CONSTRAINT opportunities_stage_check CHECK (stage IN ('new','discovery','estimating','proposal','revisions','on_hold','won','lost'));
