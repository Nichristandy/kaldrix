CREATE TABLE comic_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comic_id TEXT NOT NULL REFERENCES comics(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  relative_path TEXT NOT NULL,   -- relative to STORAGE_DIR, e.g. cache/<comicId>/00001.webp
  mime_type TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  size_bytes INTEGER,
  UNIQUE (comic_id, page_number)
);
