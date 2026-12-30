CREATE TABLE IF NOT EXISTS monitor_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active INTEGER NOT NULL,
  runtime_state TEXT NOT NULL,
  mode TEXT NOT NULL,
  updated_ts INTEGER NOT NULL,
  next_window_start_ts INTEGER,
  current_window_end_ts INTEGER,
  hardware_floor_dba REAL NOT NULL DEFAULT 29.5,
  calibrated INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO monitor_state (
  id,
  active,
  runtime_state,
  mode,
  updated_ts,
  next_window_start_ts,
  current_window_end_ts,
  hardware_floor_dba,
  calibrated
) VALUES (1, 0, 'IDLE_SCHEDULE', 'AUTO', 0, NULL, NULL, 29.5, 0);

CREATE TABLE IF NOT EXISTS samples_2s (
  ts INTEGER PRIMARY KEY,
  laeq REAL NOT NULL,
  lafmax REAL NOT NULL,
  leq_speech REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS rollups_1m (
  minute_ts INTEGER PRIMARY KEY,
  laeq REAL NOT NULL,
  lafmax REAL NOT NULL,
  leq_speech REAL NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 30
);

CREATE INDEX IF NOT EXISTS idx_rollups_1m_minute_ts
  ON rollups_1m (minute_ts);

CREATE TABLE IF NOT EXISTS course_slots (
  slot_id TEXT PRIMARY KEY,
  start_ts INTEGER NOT NULL,
  end_ts INTEGER NOT NULL,
  category TEXT NOT NULL,
  CHECK (end_ts > start_ts)
);

CREATE INDEX IF NOT EXISTS idx_course_slots_window
  ON course_slots (start_ts, end_ts);
