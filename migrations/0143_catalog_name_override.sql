-- Protect an explicitly curated title without taking ownership of unrelated D-Tools fields.
ALTER TABLE core.products ADD COLUMN name_override boolean NOT NULL DEFAULT false;
