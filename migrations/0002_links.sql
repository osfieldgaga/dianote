-- Then and related links. Each end is an item or a junction.
CREATE TABLE links (
  id         TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('then', 'related')),
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  seq        INTEGER NOT NULL,
  CHECK (from_id != to_id)
);
CREATE INDEX links_seq ON links (seq);
-- The same pair cannot have the same kind of link twice.
CREATE UNIQUE INDEX links_pair ON links (from_id, to_id, kind) WHERE deleted_at IS NULL;

-- A junction without a project sits on the Overview.
CREATE TABLE junctions (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES items (id),
  x          REAL,
  y          REAL,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  seq        INTEGER NOT NULL
);
CREATE INDEX junctions_seq ON junctions (seq);
