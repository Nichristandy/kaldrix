CREATE TABLE comics (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  source_format TEXT NOT NULL CHECK (source_format IN ('cbr', 'cbz', 'pdf')),
  original_path TEXT NOT NULL,            -- relative to STORAGE_DIR, opaque-id based
  original_size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('uploading', 'queued', 'processing', 'ready', 'failed')),
  page_count INTEGER,
  cover_path TEXT,
  cache_path TEXT,
  processing_error TEXT,
  processing_version TEXT,
  optimization_format TEXT,
  optimization_quality INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Exact duplicate uploads are rejected; the unique index makes this race-safe.
CREATE UNIQUE INDEX idx_comics_sha256 ON comics (sha256);
CREATE INDEX idx_comics_title ON comics (title COLLATE NOCASE);
CREATE INDEX idx_comics_created_at ON comics (created_at);
CREATE INDEX idx_comics_status ON comics (status);

CREATE TABLE reading_progress (
  comic_id TEXT PRIMARY KEY REFERENCES comics(id) ON DELETE CASCADE,
  current_page INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_reading_progress_updated_at ON reading_progress (updated_at);
