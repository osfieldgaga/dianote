-- One row that counts every change, so a device can ask for "everything since N".
CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO meta (key, value) VALUES ('seq', 0);

CREATE TABLE items (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL CHECK (type IN ('note', 'task', 'project')),
  title        TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  status       TEXT CHECK (status IN ('todo', 'doing', 'done', 'skipped', 'cancelled')),
  start_date   TEXT,
  due_date     TEXT,
  project_id   TEXT REFERENCES items (id),
  x            REAL,
  y            REAL,
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  completed_at TEXT,
  -- Deleted items are kept, so undo works and other devices hear about it.
  deleted_at   TEXT,
  rev          INTEGER NOT NULL,          -- goes up on every change
  body_rev     INTEGER NOT NULL,          -- rev when the body last changed
  body_client  TEXT NOT NULL DEFAULT '',  -- browser tab that last changed the body
  seq          INTEGER NOT NULL,
  CHECK ((type = 'note') = (status IS NULL)),
  CHECK (type != 'project' OR project_id IS NULL),
  CHECK (start_date IS NULL OR due_date IS NULL OR due_date >= start_date)
);
CREATE INDEX items_seq ON items (seq);

CREATE TABLE attachments (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES items (id),
  file_name   TEXT NOT NULL,
  file_type   TEXT NOT NULL,
  size        INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX attachments_item ON attachments (item_id);

-- The other version of a body, when two devices changed the same item.
CREATE TABLE conflicts (
  id         TEXT PRIMARY KEY,
  item_id    TEXT NOT NULL REFERENCES items (id),
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
