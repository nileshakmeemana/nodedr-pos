// Applies prisma/migrations/*/migration.sql with better-sqlite3, without
// Prisma's schema-engine binary.
//
// Used by the Windows desktop build (packaging/windows): the schema engine is a
// platform-specific executable that would have to be downloaded per OS at
// build time, while better-sqlite3 is already in the app. Docker keeps using
// `prisma migrate deploy`.
//
// Bookkeeping is written to Prisma's own `_prisma_migrations` table, in the
// same shape and with the same checksum (sha256 of migration.sql), so a
// database migrated here is accepted by `prisma migrate deploy` and the other
// way round.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

function dbFileFromUrl(url) {
  const raw = String(url || 'file:./data/pos.db').replace(/^file:/, '').split('?')[0];
  return path.resolve(raw);
}

function listMigrations(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'migration.sql')))
    .map((e) => e.name)
    .sort();
}

// Returns the names of migrations applied by this call.
function migrate({ databaseUrl = process.env.DATABASE_URL, migrationsDir = path.join(__dirname, '../../prisma/migrations'), log = console.log } = {}) {
  const Database = require('better-sqlite3');
  const file = dbFileFromUrl(databaseUrl);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.exec(MIGRATIONS_TABLE);
    const failed = db.prepare('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL').all();
    if (failed.length) {
      throw new Error(`A previous migration did not finish: ${failed.map((r) => r.migration_name).join(', ')}. Restore a backup of the database before retrying.`);
    }
    const done = new Set(db.prepare('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL').all().map((r) => r.migration_name));
    const applied = [];
    for (const name of listMigrations(migrationsDir)) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      const id = crypto.randomUUID();
      db.prepare('INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) VALUES (?, ?, ?, ?, 0)').run(id, checksum, name, new Date().toISOString());
      // Prisma's SQLite migrations toggle PRAGMA foreign_keys around table
      // rebuilds; that pragma is a no-op inside a transaction, so such
      // scripts run as-is (exactly how Prisma runs them). Everything else is
      // atomic.
      if (/PRAGMA\s+foreign_keys/i.test(sql)) db.exec(sql);
      else db.transaction(() => db.exec(sql))();
      db.prepare('UPDATE _prisma_migrations SET finished_at = ?, applied_steps_count = 1 WHERE id = ?').run(new Date().toISOString(), id);
      applied.push(name);
      log(`applied migration ${name}`);
    }
    if (!applied.length) log('database is up to date');
    return applied;
  } finally {
    db.close();
  }
}

module.exports = { migrate, dbFileFromUrl };

if (require.main === module) {
  try {
    migrate();
  } catch (err) {
    console.error(`migration failed: ${err.message}`);
    process.exit(1);
  }
}
