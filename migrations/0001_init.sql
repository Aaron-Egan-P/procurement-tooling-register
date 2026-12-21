-- Tooling register schema
CREATE TABLE IF NOT EXISTS tools (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  site          TEXT    NOT NULL,              -- one sheet in the old workbook = one site
  purchase_date TEXT,                          -- ISO yyyy-mm-dd when parseable
  date_raw      TEXT,                          -- original text when not a clean date
  order_no      TEXT,
  qty           REAL,
  description   TEXT    NOT NULL,
  bay           TEXT,
  assigned_to   TEXT,                          -- department / employee / service-vehicle rego
  vendor        TEXT,
  docket        TEXT,
  serial        TEXT,                          -- engraved code or serial number
  notes         TEXT,
  section       TEXT,                          -- sub-heading in the sheet, e.g. "SERVICE VEHICLE - S480-DLK"
  status        TEXT    NOT NULL DEFAULT 'In service',
  source        TEXT    NOT NULL DEFAULT 'manual', -- 'manual' or 'import'
  import_id     INTEGER,
  source_row    INTEGER,
  fingerprint   TEXT,                          -- set on import; used to skip re-imported rows
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_tools_site   ON tools(site);
CREATE INDEX IF NOT EXISTS idx_tools_fp     ON tools(fingerprint);
CREATE INDEX IF NOT EXISTS idx_tools_serial ON tools(serial);

CREATE TABLE IF NOT EXISTS imports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  filename   TEXT,
  sheet      TEXT,
  site       TEXT,
  mode       TEXT,
  inserted   INTEGER,
  skipped    INTEGER,
  deleted    INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS tool_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_id  INTEGER,
  site     TEXT,
  action   TEXT,      -- create / update / delete
  changes  TEXT,      -- JSON {field: [old, new]} or full row on delete
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  by_user  TEXT
);
CREATE INDEX IF NOT EXISTS idx_log_tool ON tool_log(tool_id);
