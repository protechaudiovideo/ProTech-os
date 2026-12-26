-- Retain proposal history and the original D-Tools ID so refreshing cannot
-- recreate a deleted opportunity. Existing records remain visible.
ALTER TABLE proposals.opportunities ADD COLUMN deleted_at timestamptz;
