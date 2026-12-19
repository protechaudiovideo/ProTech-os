-- Display metadata is independent of source project names, addresses and original files.
ALTER TABLE datamove.companycam_projects ADD COLUMN photo_folder jsonb;
