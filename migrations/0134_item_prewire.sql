-- Optional extra trade. Leave existing estimates untouched, including explicit zeros.
ALTER TABLE projects.items ADD COLUMN prewire_hours_per_unit double precision
  CHECK (prewire_hours_per_unit BETWEEN 0 AND 1000000);
