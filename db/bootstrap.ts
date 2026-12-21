import "server-only";
import type BetterSqlite3 from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { rebuildSummaryStatements, resetQueuedInventory } from "@/db/inventory";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

const BOOTSTRAP_VERSION = 18;

type Database = BetterSqlite3.Database;

function tableExists(sqlite: Database, table: string): boolean {
  const row = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { ok?: number } | undefined;
  return row?.ok === 1;
}

function columnExists(sqlite: Database, table: string, column: string): boolean {
  if (!tableExists(sqlite, table)) return false;
  const columns = sqlite.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>;
  return columns.some((item) => item.name === column);
}

function ensureColumn(sqlite: Database, table: string, definition: string): void {
  const column = definition.trim().split(/\s+/)[0]?.replaceAll('"', "");
  if (!column || columnExists(sqlite, table, column)) return;
  sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

function backupBeforeUpgrade(sqlite: Database): string | null {
  if (!env.BOOKSHELF_AUTO_BACKUP || sqlite.name === ":memory:" || !fs.existsSync(sqlite.name)) return null;
  const objectCount = (sqlite.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type IN ('table', 'view')").get() as { count: number }).count;
  if (objectCount === 0) return null;
  fs.mkdirSync(env.backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(env.backupsDir, `pre-next-bootstrap-${stamp}.sqlite`);
  const quotedTarget = target.replaceAll("'", "''");
  // VACUUM INTO produces a consistent snapshot, including committed WAL data.
  // A failed backup must stop migration; copying an active main file is unsafe.
  sqlite.exec(`VACUUM INTO '${quotedTarget}'`);
  return target;
}

function createBaseline(sqlite: Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS member (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      email TEXT,
      name TEXT,
      description TEXT,
      role TEXT NOT NULL DEFAULT 'USER'
    );

    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      totalvolume TEXT,
      description TEXT,
      sync TEXT,
      type TEXT,
      name TEXT,
      cover TEXT,
      isdeleted INTEGER,
      systemmodstamp TEXT,
      order_no TEXT,
      createddate TEXT DEFAULT CURRENT_TIMESTAMP,
      author TEXT,
      createdbyid TEXT,
      encrypt TEXT,
      sfid TEXT,
      hc_lastop TEXT,
      hc_err TEXT,
      owner_id INTEGER,
      cover_generated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (owner_id) REFERENCES member (id) ON DELETE RESTRICT ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS book_categories (
      name TEXT PRIMARY KEY,
      createddate TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS persistent_logins (
      username TEXT NOT NULL,
      series TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      last_used TIMESTAMP NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_volumes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seq INTEGER,
      book INTEGER NOT NULL,
      cover TEXT,
      originalUrl TEXT,
      isbn13 TEXT,
      price TEXT,
      ispurchased INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      type TEXT,
      volume INTEGER,
      noneedtobuy INTEGER DEFAULT 0,
      isbn TEXT,
      description TEXT,
      link TEXT,
      pubdate TEXT,
      createddate TEXT,
      author TEXT,
      cover_generated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (book) REFERENCES books (id) ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS branchbook (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booklink TEXT,
      purchaseurl TEXT,
      branch TEXT,
      uuid TEXT UNIQUE,
      volume REAL,
      name TEXT,
      price TEXT,
      branchname TEXT,
      grade TEXT,
      createddate TEXT DEFAULT CURRENT_TIMESTAMP,
      book INTEGER,
      book_volume_id INTEGER,
      systemmodstamp TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (book) REFERENCES books (id) ON DELETE CASCADE,
      FOREIGN KEY (book_volume_id) REFERENCES book_volumes (id) ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS branch_inventory_summary (
      branch TEXT NOT NULL PRIMARY KEY,
      branch_name TEXT NOT NULL,
      stock_count INTEGER NOT NULL DEFAULT 0,
      priced_count INTEGER NOT NULL DEFAULT 0,
      total_amount INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stock_refresh_job (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      running INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      processed INTEGER NOT NULL DEFAULT 0,
      success INTEGER NOT NULL DEFAULT 0,
      empty INTEGER NOT NULL DEFAULT 0,
      fail INTEGER NOT NULL DEFAULT 0,
      percent INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      updated_at TEXT,
      status TEXT NOT NULL DEFAULT 'IDLE',
      requested_by INTEGER,
      lock_token TEXT,
      started_at TEXT,
      finished_at TEXT,
      heartbeat_at TEXT,
      FOREIGN KEY (requested_by) REFERENCES member(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS app_sessions (
      id_hash TEXT PRIMARY KEY,
      member_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      user_agent_hash TEXT,
      FOREIGN KEY (member_id) REFERENCES member(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS backup_upload_job (
      upload_id TEXT PRIMARY KEY,
      owner_id INTEGER NOT NULL,
      original_filename TEXT NOT NULL,
      total_size INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      uploaded_chunks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'UPLOADING',
      message TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      lock_token TEXT,
      FOREIGN KEY (owner_id) REFERENCES member(id) ON DELETE CASCADE
    );
  `);
}

function upgradeLegacySchema(sqlite: Database): void {
  ensureColumn(sqlite, "member", "role TEXT NOT NULL DEFAULT 'USER'");
  ensureColumn(sqlite, "books", "owner_id INTEGER REFERENCES member(id) ON DELETE RESTRICT ON UPDATE CASCADE");
  ensureColumn(sqlite, "books", "cover_generated INTEGER NOT NULL DEFAULT 0");
  ensureColumn(sqlite, "book_volumes", "cover_generated INTEGER NOT NULL DEFAULT 0");
  ensureColumn(sqlite, "branchbook", "book_volume_id INTEGER REFERENCES book_volumes(id) ON DELETE CASCADE ON UPDATE CASCADE");

  ensureColumn(sqlite, "stock_refresh_job", "status TEXT NOT NULL DEFAULT 'IDLE'");
  ensureColumn(sqlite, "stock_refresh_job", "requested_by INTEGER REFERENCES member(id) ON DELETE SET NULL");
  ensureColumn(sqlite, "stock_refresh_job", "lock_token TEXT");
  ensureColumn(sqlite, "stock_refresh_job", "started_at TEXT");
  ensureColumn(sqlite, "stock_refresh_job", "finished_at TEXT");
  ensureColumn(sqlite, "stock_refresh_job", "heartbeat_at TEXT");

  const owner = sqlite.prepare("SELECT id FROM member WHERE username = ? COLLATE NOCASE LIMIT 1")
    .get(env.BOOKSHELF_LEGACY_OWNER_USERNAME) as { id: number } | undefined;
  const ownerless = sqlite.prepare("SELECT COUNT(*) AS count FROM books WHERE owner_id IS NULL").get() as { count: number };
  if (!owner && ownerless.count > 0) {
    throw new Error("Ownerless books exist. Set BOOKSHELF_LEGACY_OWNER_USERNAME to an existing account before migration.");
  }
  if (owner) {
    sqlite.prepare("UPDATE books SET owner_id = ? WHERE owner_id IS NULL").run(owner.id);
    sqlite.prepare("UPDATE member SET role = 'ADMIN' WHERE id = ? AND role = 'USER'").run(owner.id);
  }

  linkUnambiguousStockVolumes(sqlite);
}

function linkUnambiguousStockVolumes(sqlite: Database): void {
  const candidates = sqlite.prepare(`
    SELECT bb.id AS branchBookId, MIN(bv.id) AS volumeId, COUNT(bv.id) AS matchCount
    FROM branchbook bb
    JOIN book_volumes bv
      ON bv.book = bb.book
     AND bv.volume = bb.volume
    WHERE bb.book_volume_id IS NULL
    GROUP BY bb.id
    HAVING COUNT(bv.id) = 1
  `).all() as Array<{ branchBookId: number; volumeId: number; matchCount: number }>;
  const update = sqlite.prepare("UPDATE branchbook SET book_volume_id = ? WHERE id = ? AND book_volume_id IS NULL");
  for (const row of candidates) update.run(row.volumeId, row.branchBookId);
}

function createIndexesAndSeed(sqlite: Database): void {
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_books_name ON books(name);
    CREATE INDEX IF NOT EXISTS idx_books_author ON books(author);
    CREATE INDEX IF NOT EXISTS idx_books_type ON books(type);
    CREATE INDEX IF NOT EXISTS idx_books_type_id ON books(type, id);
    CREATE INDEX IF NOT EXISTS idx_books_owner_id ON books(owner_id);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_book ON book_volumes(book);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_book_volume ON book_volumes(book, volume);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_isbn13 ON book_volumes(isbn13);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_ispurchased ON book_volumes(ispurchased);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_stock_refresh_target ON book_volumes(ispurchased, noneedtobuy, id);
    CREATE INDEX IF NOT EXISTS idx_book_volumes_createddate ON book_volumes(createddate);
    CREATE INDEX IF NOT EXISTS idx_branchbook_book ON branchbook(book);
    CREATE INDEX IF NOT EXISTS idx_branchbook_branch ON branchbook(branch);
    CREATE INDEX IF NOT EXISTS idx_branchbook_book_volume ON branchbook(book, volume);
    CREATE INDEX IF NOT EXISTS idx_branchbook_book_volume_id ON branchbook(book_volume_id);
    CREATE INDEX IF NOT EXISTS idx_branch_inventory_summary_total_amount ON branch_inventory_summary(total_amount);
    CREATE INDEX IF NOT EXISTS idx_branch_inventory_summary_updated_at ON branch_inventory_summary(updated_at);
    CREATE INDEX IF NOT EXISTS idx_app_sessions_member ON app_sessions(member_id);
    CREATE INDEX IF NOT EXISTS idx_app_sessions_expires ON app_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_backup_upload_owner ON backup_upload_job(owner_id);
    CREATE INDEX IF NOT EXISTS idx_backup_upload_status ON backup_upload_job(status);

    INSERT OR IGNORE INTO book_categories(name)
      SELECT DISTINCT TRIM(type) FROM books WHERE type IS NOT NULL AND TRIM(type) <> '';

    INSERT OR IGNORE INTO stock_refresh_job(
      id, running, completed, failed, total, processed, success, empty, fail, percent, message, updated_at, status
    ) VALUES (
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, '아직 실행한 일괄 갱신 작업이 없습니다.', CURRENT_TIMESTAMP, 'IDLE'
    );
  `);
}

export function bootstrapDatabase(sqlite: Database): void {
  sqlite.function("normalize_nfc", { deterministic: true }, (value: unknown) =>
    typeof value === "string" ? value.normalize("NFC") : value == null ? "" : String(value));
  fs.mkdirSync(env.dataDir, { recursive: true });
  fs.mkdirSync(env.coversDir, { recursive: true });
  fs.mkdirSync(env.uploadsDir, { recursive: true });
  fs.mkdirSync(env.backupsDir, { recursive: true });

  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");

  function isApplied(version = BOOTSTRAP_VERSION): boolean {
    return tableExists(sqlite, "bookshelf_migrations") && Boolean(sqlite.prepare(
      "SELECT 1 FROM bookshelf_migrations WHERE version = ?"
    ).get(version));
  }
  if (isApplied()) return;
  const backup = backupBeforeUpgrade(sqlite);

  const transaction = sqlite.transaction(() => {
    if (isApplied()) return;
    if (!isApplied(1)) {
      createBaseline(sqlite);
      upgradeLegacySchema(sqlite);
      createIndexesAndSeed(sqlite);
      sqlite.exec("CREATE TABLE IF NOT EXISTS bookshelf_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, backup_path TEXT)");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (1, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    // Version 2 only adds job scope metadata; never re-run legacy data or role adoption.
    if (!isApplied(2)) {
      ensureColumn(sqlite, "stock_refresh_job", "mode TEXT NOT NULL DEFAULT 'REPLACE_ALL'");
      ensureColumn(sqlite, "stock_refresh_job", "scope_book_id INTEGER REFERENCES books(id) ON DELETE SET NULL");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (2, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(3)) {
      ensureColumn(sqlite, "stock_refresh_job", "run_id TEXT");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (3, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(4)) {
      sqlite.exec(`CREATE TABLE IF NOT EXISTS stock_refresh_completion (
        owner_id INTEGER PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL
      )`);
      sqlite.exec(`INSERT OR IGNORE INTO stock_refresh_completion(owner_id, run_id)
        SELECT requested_by, run_id FROM stock_refresh_job
        WHERE requested_by IS NOT NULL AND run_id IS NOT NULL AND status IN ('COMPLETED','FAILED')`);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (4, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(5)) {
      sqlite.exec(`
        CREATE TABLE stock_refresh_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_id INTEGER NOT NULL REFERENCES member(id) ON DELETE CASCADE,
          book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          volume_id INTEGER NOT NULL REFERENCES book_volumes(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL,
          isbn13 TEXT,
          status TEXT NOT NULL,
          code TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(run_id, volume_id)
        );
        CREATE INDEX idx_stock_refresh_log_owner_volume ON stock_refresh_log(owner_id, volume_id, id DESC);
        CREATE INDEX idx_stock_refresh_log_owner_id ON stock_refresh_log(owner_id, id DESC);
        CREATE TABLE stock_refresh_job_target (
          job_id INTEGER NOT NULL REFERENCES stock_refresh_job(id) ON DELETE CASCADE,
          volume_id INTEGER NOT NULL REFERENCES book_volumes(id) ON DELETE CASCADE,
          PRIMARY KEY(job_id, volume_id)
        );
      `);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (5, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(6)) {
      sqlite.exec(`CREATE TABLE metadata_enrichment_job (
        owner_id INTEGER PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        book_ids TEXT NOT NULL,
        total INTEGER NOT NULL,
        processed INTEGER NOT NULL DEFAULT 0,
        books_updated INTEGER NOT NULL DEFAULT 0,
        volumes_updated INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (6, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(7)) {
      sqlite.exec(`CREATE TABLE stock_refresh_run (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES member(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        total INTEGER NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_stock_refresh_run_owner_id ON stock_refresh_run(owner_id,id DESC);
      INSERT INTO stock_refresh_run(owner_id,run_id,status,total,started_at,finished_at)
        SELECT requested_by,run_id,status,total,started_at,finished_at FROM stock_refresh_job
        WHERE requested_by IS NOT NULL AND run_id IS NOT NULL AND status<>'IDLE';`);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (7, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(8)) {
      ensureColumn(sqlite, "stock_refresh_job", "notified_run_id TEXT");
      for (const definition of ["processed INTEGER", "success INTEGER", "empty INTEGER", "fail INTEGER", "message TEXT", "mode TEXT"]) {
        ensureColumn(sqlite, "stock_refresh_run", definition);
      }
      sqlite.exec(`
        UPDATE stock_refresh_job SET run_id=lower(hex(randomblob(16)))
          WHERE status IN ('QUEUED','RUNNING') AND run_id IS NULL AND requested_by IS NOT NULL;
        INSERT OR IGNORE INTO stock_refresh_job_target(job_id,volume_id)
          SELECT 1,v.id FROM stock_refresh_job j JOIN books b ON b.owner_id=j.requested_by JOIN book_volumes v ON v.book=b.id
          WHERE j.status='QUEUED' AND j.mode IN ('REPLACE_ALL','APPEND_BOOK') AND (j.mode='REPLACE_ALL' OR b.id=j.scope_book_id)
          AND COALESCE(v.ispurchased,0)=0 AND COALESCE(v.noneedtobuy,0)=0;
        UPDATE stock_refresh_run AS r SET (processed,success,empty,fail,message,mode)=
          (SELECT processed,success,empty,fail,message,mode FROM stock_refresh_job WHERE run_id=r.run_id)
          WHERE EXISTS (SELECT 1 FROM stock_refresh_job WHERE run_id=r.run_id AND requested_by=r.owner_id);
        INSERT OR IGNORE INTO stock_refresh_run(owner_id,run_id,status,total,created_at)
          SELECT owner_id,run_id,'ARCHIVED',COUNT(*),MIN(created_at) FROM stock_refresh_log
          WHERE status='FAILED' GROUP BY owner_id,run_id;
        CREATE TABLE stock_refresh_error (
          id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES stock_refresh_run(run_id) ON DELETE CASCADE,
          book_id INTEGER NOT NULL, volume_id INTEGER NOT NULL, book_name TEXT NOT NULL, volume_name TEXT NOT NULL,
          volume INTEGER, isbn13 TEXT, code TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
          resolved_at TEXT, UNIQUE(run_id,volume_id)
        );
        CREATE INDEX idx_stock_refresh_error_open_volume ON stock_refresh_error(volume_id) WHERE resolved_at IS NULL;
        INSERT INTO stock_refresh_error(run_id,book_id,volume_id,book_name,volume_name,volume,isbn13,code,message,created_at)
          SELECT l.run_id,b.id,v.id,COALESCE(b.name,'제목 없음'),COALESCE(v.name,b.name,'제목 없음'),
            v.volume,l.isbn13,l.code,l.message,l.created_at FROM stock_refresh_log l
          JOIN books b ON b.id=l.book_id AND b.owner_id=l.owner_id
          JOIN book_volumes v ON v.id=l.volume_id AND v.book=b.id
          JOIN stock_refresh_run r ON r.run_id=l.run_id AND r.owner_id=l.owner_id WHERE l.status='FAILED';
        UPDATE stock_refresh_error AS e SET resolved_at=(
          SELECT MIN(next.created_at) FROM stock_refresh_log original JOIN stock_refresh_log next
            ON next.owner_id=original.owner_id AND next.volume_id=original.volume_id AND next.id>original.id
          WHERE original.run_id=e.run_id AND original.volume_id=e.volume_id AND next.status IN ('SUCCESS','EMPTY')
        );
      `);
      const queued = sqlite.prepare(`SELECT requested_by ownerId, mode, scope_book_id bookId
        FROM stock_refresh_job WHERE id=1 AND status='QUEUED' AND requested_by IS NOT NULL`).get() as
        { ownerId: number; mode: string; bookId: number | null } | undefined;
      if (queued?.mode === "REPLACE_ALL") resetQueuedInventory(sqlite, queued.ownerId, null, false);
      if (queued?.mode === "APPEND_BOOK" && queued.bookId != null) resetQueuedInventory(sqlite, queued.ownerId, queued.bookId, false);
      if (queued?.mode === "REFRESH_SELECTED") resetQueuedInventory(sqlite, queued.ownerId, null, true);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (8, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(9)) {
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (9, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(10)) {
      sqlite.exec(`CREATE TABLE IF NOT EXISTS aladin_inventory_product (
        isbn TEXT PRIMARY KEY NOT NULL, item_id TEXT NOT NULL, verified_at INTEGER NOT NULL
      )`);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (10, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(11)) {
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (11, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(12)) {
      // Superseded by v16. Preserve all legacy offers when upgrading directly.
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (12, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(13)) {
      sqlite.exec(`CREATE TABLE IF NOT EXISTS aladin_worker_cookie (
        owner_id INTEGER PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE, sealed BLOB NOT NULL
      )`);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (13, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(14)) {
      sqlite.exec("DROP TABLE IF EXISTS aladin_browser_connection");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (14, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(15)) {
      ensureColumn(sqlite, "aladin_worker_cookie", "last_home_request_at INTEGER NOT NULL DEFAULT 0");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (15, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(16)) {
      sqlite.exec(`DROP INDEX IF EXISTS ux_branchbook_book_branch;
        CREATE INDEX IF NOT EXISTS idx_branchbook_volume_branch ON branchbook(book_volume_id, branch);
        CREATE TABLE IF NOT EXISTS worker_heartbeat (
          id INTEGER PRIMARY KEY CHECK(id=1), seen_at TEXT NOT NULL, running INTEGER NOT NULL
        )`);
      linkUnambiguousStockVolumes(sqlite);
      rebuildSummaryStatements(sqlite);
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (16, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(17)) {
      ensureColumn(sqlite, "book_volumes", "out_of_print INTEGER");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (17, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
    if (!isApplied(18)) {
      ensureColumn(sqlite, "book_volumes", "sold_out INTEGER");
      sqlite.prepare("INSERT INTO bookshelf_migrations(version, applied_at, backup_path) VALUES (18, ?, ?)")
        .run(new Date().toISOString(), backup);
    }
  });
  transaction.immediate();

  logger.info("SQLite bootstrap complete", { databasePath: env.databasePath, version: BOOTSTRAP_VERSION });
}
