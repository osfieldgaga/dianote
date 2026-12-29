-- Marks a task as a milestone. Only tasks show it.
ALTER TABLE items ADD COLUMN milestone INTEGER NOT NULL DEFAULT 0;
