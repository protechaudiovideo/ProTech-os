-- NULL keeps the existing folder inferred from the job, client and import ledger.
-- An explicit choice belongs to Photos, independently of the original media source.
ALTER TABLE core.photos ADD COLUMN folder_override jsonb;
