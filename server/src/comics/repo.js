const SORTS = {
  title: 'c.title COLLATE NOCASE',
  createdAt: 'c.created_at',
  lastRead: 'rp.updated_at',
};

const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export function toDto(row) {
  return {
    id: row.id,
    title: row.title,
    originalFilename: row.original_filename,
    format: row.source_format,
    status: row.status,
    pageCount: row.page_count,
    sizeBytes: row.original_size_bytes,
    hasCover: Boolean(row.cover_path),
    processingError: row.status === 'failed' ? row.processing_error : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    progress: row.last_read_at ? { currentPage: row.current_page, updatedAt: row.last_read_at } : null,
  };
}

export function createComicsRepo(db) {
  const base = `SELECT c.*, rp.current_page, rp.updated_at AS last_read_at
                FROM comics c LEFT JOIN reading_progress rp ON rp.comic_id = c.id`;
  const byId = db.prepare(`${base} WHERE c.id = ?`);
  const bySha = db.prepare('SELECT id FROM comics WHERE sha256 = ?');
  const insert = db.prepare(`INSERT INTO comics
    (id, title, original_filename, source_format, original_path, original_size_bytes, sha256, status, created_at, updated_at)
    VALUES (@id, @title, @originalFilename, @format, @originalPath, @sizeBytes, @sha256, @status, @now, @now)`);

  return {
    get: (id) => byId.get(id),
    findIdBySha256: (sha) => bySha.get(sha)?.id,

    insert(comic) {
      insert.run({ status: 'queued', now: new Date().toISOString(), ...comic });
      return byId.get(comic.id);
    },

    list({ q, status, format, sort, order, page, limit }) {
      const where = [];
      const params = [];
      if (q) {
        where.push("c.title LIKE ? ESCAPE '\\'");
        params.push(`%${likeEscape(q)}%`);
      }
      if (status) { where.push('c.status = ?'); params.push(status); }
      if (format) { where.push('c.source_format = ?'); params.push(format); }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const direction = order === 'asc' ? 'ASC' : 'DESC';
      // Sort column and direction come from whitelists, never from user text.
      const orderBy = `${SORTS[sort]} ${direction}${sort === 'lastRead' ? ' NULLS LAST' : ''}, c.created_at DESC, c.id`;

      const total = db.prepare(`SELECT COUNT(*) AS n FROM comics c ${clause}`).get(...params).n;
      const rows = db
        .prepare(`${base} ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
        .all(...params, limit, (page - 1) * limit);
      return { rows, total };
    },

    markProcessing: (id) =>
      db.prepare("UPDATE comics SET status = 'processing', processing_error = NULL, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), id),

    markFailed: (id, message) =>
      db.prepare("UPDATE comics SET status = 'failed', processing_error = ?, updated_at = ? WHERE id = ?")
        .run(message, new Date().toISOString(), id),

    /** Replace page rows and flip to `ready` in one transaction. */
    completeProcessing: db.transaction((id, r) => {
      db.prepare('DELETE FROM comic_pages WHERE comic_id = ?').run(id);
      const insertPage = db.prepare(`INSERT INTO comic_pages
        (comic_id, page_number, relative_path, mime_type, width, height, size_bytes)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const p of r.pages) {
        insertPage.run(id, p.pageNumber, p.relativePath, p.mimeType, p.width, p.height, p.sizeBytes);
      }
      db.prepare(`UPDATE comics SET status = 'ready', page_count = ?, cover_path = ?, cache_path = ?,
        processing_error = NULL, processing_version = ?, optimization_format = ?, optimization_quality = ?,
        updated_at = ? WHERE id = ?`)
        .run(r.pageCount, r.coverPath, r.cachePath, r.version, r.pages.length ? r.format : null,
          r.pages.length ? r.quality : null, new Date().toISOString(), id);
    }),

    pages: (id) => db.prepare('SELECT * FROM comic_pages WHERE comic_id = ? ORDER BY page_number').all(id),

    getPage: (id, pageNumber) =>
      db.prepare('SELECT * FROM comic_pages WHERE comic_id = ? AND page_number = ?').get(id, pageNumber),

    getProgress: (id) => db.prepare('SELECT current_page, updated_at FROM reading_progress WHERE comic_id = ?').get(id),

    saveProgress(id, currentPage) {
      const updatedAt = new Date().toISOString();
      db.prepare(`INSERT INTO reading_progress (comic_id, current_page, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(comic_id) DO UPDATE SET current_page = excluded.current_page, updated_at = excluded.updated_at`)
        .run(id, currentPage, updatedAt);
      return { currentPage, updatedAt };
    },

    /** Only finished comics (ready or failed) can be queued again. Returns true if queued. */
    requeue: (id) =>
      db.prepare("UPDATE comics SET status = 'queued', processing_error = NULL, updated_at = ? WHERE id = ? AND status IN ('ready', 'failed')")
        .run(new Date().toISOString(), id).changes > 0,

    /** After a crash, comics stuck mid-processing go back to the queue. */
    resetInterrupted() {
      return db
        .prepare("UPDATE comics SET status = 'queued', updated_at = ? WHERE status IN ('processing', 'uploading')")
        .run(new Date().toISOString()).changes;
    },
    queuedIds: () => db.prepare("SELECT id FROM comics WHERE status = 'queued' ORDER BY created_at").all().map((r) => r.id),
  };
}
