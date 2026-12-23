-- Existing estimates are unknown until set. An explicit zero means no labor for that trade.
ALTER TABLE projects.items
  ADD COLUMN install_hours_per_unit double precision CHECK (install_hours_per_unit BETWEEN 0 AND 1000000),
  ADD COLUMN programming_hours_per_unit double precision CHECK (programming_hours_per_unit BETWEEN 0 AND 1000000);
