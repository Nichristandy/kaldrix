const OWNER_ID = 'owner';

export function createOwnerRepo(db) {
  const getOne = db.prepare('SELECT id, username, password_hash AS passwordHash FROM owner LIMIT 1');
  const getByName = db.prepare('SELECT id, username, password_hash AS passwordHash FROM owner WHERE username = ?');
  const insert = db.prepare(
    'INSERT INTO owner (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );

  return {
    exists: () => getOne.get() !== undefined,
    get: () => getOne.get(),
    findByUsername: (username) => getByName.get(username),
    /** Returns the new owner, or null when an owner already exists (race-safe via PK/CHECK). */
    create(username, passwordHash) {
      const now = new Date().toISOString();
      try {
        insert.run(OWNER_ID, username, passwordHash, now, now);
        return { id: OWNER_ID, username };
      } catch (err) {
        if (String(err.code).startsWith('SQLITE_CONSTRAINT')) return null;
        throw err;
      }
    },
  };
}
