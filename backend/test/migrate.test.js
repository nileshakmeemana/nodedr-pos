const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { migrate } = require('../src/lib/migrate');

const MIGRATIONS = path.join(__dirname, '..', 'prisma', 'migrations');

test('desktop migration runner: applies every migration once, Prisma-compatible bookkeeping', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storely-migrate-'));
  const url = `file:${path.join(dir, 'pos.db')}`;
  try {
    const names = fs.readdirSync(MIGRATIONS).filter((n) => fs.existsSync(path.join(MIGRATIONS, n, 'migration.sql'))).sort();
    assert.deepEqual(migrate({ databaseUrl: url, log: () => {} }), names);
    assert.deepEqual(migrate({ databaseUrl: url, log: () => {} }), [], 'second run applies nothing');

    const db = new Database(path.join(dir, 'pos.db'), { readonly: true });
    const rows = db.prepare('SELECT migration_name, checksum, finished_at, applied_steps_count FROM _prisma_migrations ORDER BY migration_name').all();
    assert.equal(rows.length, names.length);
    for (const r of rows) {
      const sql = fs.readFileSync(path.join(MIGRATIONS, r.migration_name, 'migration.sql'), 'utf8');
      assert.equal(r.checksum, crypto.createHash('sha256').update(sql).digest('hex'), r.migration_name);
      assert.ok(r.finished_at);
      assert.equal(r.applied_steps_count, 1);
    }
    // The schema is usable: core tables exist.
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name));
    for (const t of ['User', 'ShopSettings', 'Product', 'Invoice']) assert.ok(tables.has(t), t);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop migration runner: refuses to continue after a half-applied migration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storely-migrate-'));
  const url = `file:${path.join(dir, 'pos.db')}`;
  try {
    migrate({ databaseUrl: url, log: () => {} });
    const db = new Database(path.join(dir, 'pos.db'));
    db.prepare("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'y', '99990101000000_broken', '2026-01-01')").run();
    db.close();
    assert.throws(() => migrate({ databaseUrl: url, log: () => {} }), /did not finish/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
