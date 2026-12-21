import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import BetterSqlite3 from "better-sqlite3";

vi.mock("server-only", () => ({}));
vi.mock("@/features/aladin/service", () => ({ lookupUsedStocks: vi.fn(), searchAladinBooks: vi.fn(), hydrateAladinItem: async (item: unknown) => item }));
const cookieDelete = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "expired-test-session" }), delete: cookieDelete }),
  headers: async () => new Headers()
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));

const directory = mkdtempSync(path.join(tmpdir(), "bookshelf-integration-"));
process.env.BOOKSHELF_DB_PATH = path.join(directory, "bookshelf.sqlite");
process.env.BOOKSHELF_DATA_DIR = directory;
process.env.BOOKSHELF_LEGACY_OWNER_USERNAME = "fixture-admin";
process.env.REGISTRATION = "false";
const { sqlite } = await import("@/db");
const { bootstrapDatabase } = await import("@/db/bootstrap");
const { getBookList, getBookDetail, getBookTitle, getOwnedBookOptions, searchOwnedVolumes, getManualBookCategories } = await import("@/features/books/queries");
const { addVolume, updateVolume } = await import("@/features/books/service");
const { searchInventory, getStockRefreshProgress, getBranchStocks, getBranchInventory } = await import("@/features/inventory/queries");
const jobs = await import("@/features/inventory/service");
const refreshLogs = await import("@/features/inventory/refresh-log");
const { lookupUsedStocks, searchAladinBooks } = await import("@/features/aladin/service");
const { AladinRateLimitError } = await import("@/features/aladin/client");
const { importAladinSelection } = await import("@/features/aladin/bulk-import");
const { createManualBook } = await import("@/features/books/manual-create");
const { addCategory, removeCategory } = await import("@/features/books/categories");
const { withOwnership } = await import("@/features/aladin/ownership");
const { exportExcelBackup, importExcelBackup } = await import("@/features/backup/excel");
const { getCurrentUser } = await import("@/features/auth/session");
const { signupAction } = await import("@/features/auth/actions");
const { hashPassword, verifyPassword } = await import("@/features/auth/password");
const legacySchema = readFileSync(new URL("../fixtures/legacy-schema.sql", import.meta.url), "utf8");
const databaseExistedAfterImport = existsSync(path.join(directory, "bookshelf.sqlite"));

beforeEach(() => {
  sqlite.exec("DELETE FROM app_sessions; DELETE FROM backup_upload_job; DELETE FROM branchbook; DELETE FROM branch_inventory_summary; DELETE FROM book_volumes; DELETE FROM books; DELETE FROM member;");
  sqlite.prepare("INSERT INTO member(id, username, password_hash, role) VALUES (1, 'fixture-admin', 'test-hash', 'ADMIN'), (2, 'fixture-user', 'test-hash', 'USER')").run();
  sqlite.prepare("INSERT INTO books(id, name, owner_id) VALUES (1, ?, 1), (2, 'other-owner', 2)").run("가나 100%_!\\");
  sqlite.prepare("UPDATE stock_refresh_job SET status = 'IDLE', running = 0, failed = 0, completed = 0, requested_by = NULL, lock_token = NULL, mode='REPLACE_ALL',scope_book_id=NULL").run();
  vi.mocked(lookupUsedStocks).mockReset();
  vi.mocked(searchAladinBooks).mockReset();
  cookieDelete.mockClear();
});

afterAll(() => { sqlite.close(); rmSync(directory, { recursive: true, force: true }); });

function volume(id: number, book = 1, number: number | null = 1) {
  sqlite.prepare("INSERT INTO book_volumes(id, book, seq, volume, isbn13, name) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, book, 900 + id, number, `978000000${String(id).padStart(4, "0")}`, `권 ${id}`);
}
function stock(id: number, book = 1, volumeId: number | null = null, number = 1) {
  sqlite.prepare("INSERT INTO branchbook(id, book, book_volume_id, volume, branch, branchname, name, price) VALUES (?, ?, ?, ?, ?, ?, ?, '1,000')")
    .run(id, book, volumeId, number, `SEOUL-${id}`, id % 2 ? "서울점" : "서울", "재고 100%_! 가나");
}
function item(key: string) {
  return { title: `권 ${key}`, isbn13: key, isbn: null, author: null, description: null, cover: null, priceSales: null, link: null, pubDate: null, categoryName: null };
}

describe("legacy SQLite adoption", () => {
  it("adds trimmed categories once and deletes unused categories", () => {
    const name = "프로필 추가 삭제 검증";
    addCategory(` ${name} `); addCategory(name);
    expect(sqlite.prepare("SELECT COUNT(*) count FROM book_categories WHERE name=?").get(name)).toEqual({ count: 1 });
    removeCategory(name);
    expect(getManualBookCategories()).not.toContain(name);
  });
  it("rejects invalid category names and preserves categories used by any owner", () => {
    expect(() => addCategory("   ")).toThrow("1~120");
    expect(() => removeCategory("x".repeat(121))).toThrow("1~120");
    const name = "다른 소유자 사용 분류";
    addCategory(name);
    sqlite.prepare("UPDATE books SET type=? WHERE id=2").run(name);
    expect(() => removeCategory(name)).toThrow("사용 중");
    expect(getManualBookCategories()).toContain(name);
    expect(sqlite.prepare("SELECT type FROM books WHERE id=2").get()).toEqual({ type: name });
  });
  it("offers saved categories even when no current book uses them", () => {
    sqlite.prepare("INSERT OR IGNORE INTO book_categories(name) VALUES (?)").run("저장만 한 카테고리");
    expect(getManualBookCategories()).toContain("저장만 한 카테고리");
  });
  it("preserves a trimmed category still used by a legacy book with surrounding spaces", () => {
    const name = "이전 공백 분류";
    sqlite.prepare("UPDATE books SET type=? WHERE id=2").run(` ${name} `);
    addCategory(name);
    expect(() => removeCategory(name)).toThrow("사용 중");
    expect(getManualBookCategories()).toContain(name);
    expect(sqlite.prepare("SELECT type FROM books WHERE id=2").get()).toEqual({ type: ` ${name} ` });
    sqlite.prepare("UPDATE books SET type=NULL WHERE id=2").run();
    removeCategory(name);
    expect(getManualBookCategories()).not.toContain(name);
  });
  it("does not open or migrate the database just by importing server modules", () => {
    expect(databaseExistedAfterImport).toBe(false);
  });
  it("preserves rows and links only exact, unique canonical volume matches", () => {
    const legacy = new BetterSqlite3(":memory:");
    try {
      legacy.exec(legacySchema);
      legacy.exec("INSERT INTO member(id,username,password_hash) VALUES (1,'fixture-admin','test'); INSERT INTO books(id,name,owner_id) VALUES(1,'series',1); INSERT INTO book_volumes(id,book,seq,volume) VALUES(1,1,99,2),(2,1,1,3),(3,1,2,3); INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,2,'A'),(2,1,2.5,'B'),(3,1,3,'C');");
      bootstrapDatabase(legacy);
      expect(legacy.prepare("SELECT id,book_volume_id FROM branchbook ORDER BY id").all()).toEqual([
        { id: 1, book_volume_id: 1 }, { id: 2, book_volume_id: null }, { id: 3, book_volume_id: null }
      ]);
      expect(legacy.pragma("foreign_key_check")).toEqual([]);
      legacy.prepare("UPDATE member SET role='USER' WHERE id=1").run();
      bootstrapDatabase(legacy);
      expect(legacy.prepare("SELECT role FROM member WHERE id=1").get()).toEqual({ role: "USER" });
      expect(legacy.prepare("SELECT COUNT(*) AS count FROM bookshelf_migrations").get()).toEqual({ count: 18 });
    } finally { legacy.close(); }
  });
  it("fails atomically when an ownerless database has no explicitly selected owner", () => {
    const legacy = new BetterSqlite3(":memory:");
    try {
      legacy.exec(legacySchema);
      legacy.exec("INSERT INTO member(id,username,password_hash) VALUES(1,'someone-else','test'); INSERT INTO books(id,name) VALUES(1,'unassigned');");
      expect(() => bootstrapDatabase(legacy)).toThrow("Ownerless books");
      expect(legacy.prepare("SELECT owner_id FROM books").get()).toEqual({ owner_id: null });
      expect(legacy.pragma("table_info(member)")).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: "role" })]));
    } finally { legacy.close(); }
  });
  it.each([1, 2, 3, 4, 5, 6])("upgrades an existing version-%s database without changing roles, inventory, or legacy links", version => {
    const prior = new BetterSqlite3(":memory:");
    try {
      bootstrapDatabase(prior);
      if (version === 1) prior.exec("ALTER TABLE stock_refresh_job DROP COLUMN scope_book_id; ALTER TABLE stock_refresh_job DROP COLUMN mode;");
      if (version < 3) prior.exec("ALTER TABLE stock_refresh_job DROP COLUMN run_id;");
      if (version < 4) prior.exec("DROP TABLE stock_refresh_completion;");
      if (version < 5) prior.exec("DROP TABLE stock_refresh_log; DROP TABLE stock_refresh_job_target;");
      if (version < 6) prior.exec("DROP TABLE metadata_enrichment_job;");
      prior.exec("DROP TABLE aladin_worker_cookie; DROP TABLE aladin_inventory_product; DROP TABLE stock_refresh_error; DROP TABLE stock_refresh_run;");
      prior.prepare("DELETE FROM bookshelf_migrations WHERE version>?").run(version);
      prior.exec("INSERT INTO member(id,username,password_hash,role) VALUES(1,'fixture-admin','test','USER'); INSERT INTO books(id,name,owner_id) VALUES(1,'keep',1); INSERT INTO book_volumes(id,book,volume) VALUES(1,1,1); INSERT INTO branchbook(id,book,volume,price) VALUES(1,1,1,'900');");
      const before = prior.prepare("SELECT * FROM branchbook").all();
      bootstrapDatabase(prior); bootstrapDatabase(prior);
      expect(prior.prepare("SELECT * FROM branchbook").all()).toEqual(before.map(row => ({ ...row as object, book_volume_id: 1 })));
      expect(prior.prepare("SELECT role FROM member WHERE id=1").get()).toEqual({ role: "USER" });
      expect(prior.prepare("SELECT mode,scope_book_id FROM stock_refresh_job").get()).toEqual({ mode: "REPLACE_ALL", scope_book_id: null });
      expect(prior.prepare("SELECT run_id FROM stock_refresh_job").get()).toEqual({ run_id: null });
      expect(prior.prepare("SELECT version FROM bookshelf_migrations ORDER BY version").all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }]);
      expect(prior.prepare("SELECT * FROM stock_refresh_completion").all()).toEqual([]);
    } finally { prior.close(); }
  });
  it("removes obsolete session state when upgrading a cookie-enabled database", () => {
    const prior = new BetterSqlite3(":memory:");
    try {
      bootstrapDatabase(prior);
      prior.exec(`DELETE FROM bookshelf_migrations WHERE version>=14;
        ALTER TABLE aladin_worker_cookie DROP COLUMN last_home_request_at;
        CREATE TABLE aladin_browser_connection(owner_id INTEGER PRIMARY KEY);
        INSERT INTO member(id,username,password_hash) VALUES(1,'fixture','unused');
        INSERT INTO aladin_worker_cookie(owner_id,sealed) VALUES(1,x'0123')`);
      bootstrapDatabase(prior);
      expect(prior.prepare("SELECT name FROM sqlite_master WHERE name='aladin_browser_connection'").get()).toBeUndefined();
      expect(prior.prepare("SELECT hex(sealed) AS sealed, last_home_request_at AS lastRequest FROM aladin_worker_cookie").get()).toEqual({ sealed: "0123", lastRequest: 0 });
    } finally { prior.close(); }
  });
  it("resets a queued v7 full refresh and rebuilds only its eligible targets", () => {
    const prior = new BetterSqlite3(":memory:");
    try {
      bootstrapDatabase(prior);
      prior.exec(`DROP TABLE stock_refresh_error; DROP INDEX IF EXISTS ux_branchbook_book_branch; DELETE FROM bookshelf_migrations WHERE version>=8;
        INSERT INTO member(id,username,password_hash) VALUES(1,'owner','fixture'),(2,'other','fixture');
        INSERT INTO books(id,owner_id) VALUES(1,1),(2,2);
        INSERT INTO book_volumes(id,book,volume,ispurchased) VALUES(1,1,1,0),(2,1,2,1),(3,2,1,0);
        INSERT INTO branchbook(id,book,book_volume_id,branch,price) VALUES(1,1,1,'A','100'),(2,1,2,'A','100'),(3,2,3,'B','500');
        UPDATE stock_refresh_job SET mode='REPLACE_ALL',status='QUEUED',requested_by=1;`);
      bootstrapDatabase(prior);
      expect(prior.prepare("SELECT id FROM branchbook").all()).toEqual([{ id: 3 }]);
      expect(prior.prepare("SELECT volume_id FROM stock_refresh_job_target").all()).toEqual([{ volume_id: 1 }]);
      expect(prior.prepare("SELECT branch,total_amount FROM branch_inventory_summary").all()).toEqual([{ branch: "B", total_amount: 500 }]);
    } finally { prior.close(); }
  });
  it("preserves same-branch offers from a pre-v12 database and links only unique volume matches", () => {
    volume(1); volume(2, 1, 2);
    sqlite.exec(`DELETE FROM bookshelf_migrations WHERE version>=12;
      INSERT INTO branchbook(id,book,volume,branch,price) VALUES
        (100,1,1,' SEOUL ','1200'),(101,1,1,'SEOUL','900'),(102,1,2,'SEOUL','800'),(103,1,NULL,'','400');`);
    bootstrapDatabase(sqlite);
    expect(sqlite.prepare("SELECT book_volume_id FROM branchbook ORDER BY id").pluck().all()).toEqual([1,1,2,null]);
    expect(getBranchInventory(1)).toContainEqual(expect.objectContaining({ branch: "SEOUL", stockCount: 2, totalAmount: 1700 }));
    expect(searchInventory(1, {branch:"UNKNOWN"}).total).toBe(1);
  });
  it("upgrades v16 without inferring print status from legacy stock", () => {
    volume(1); volume(2, 1, 2); stock(1, 1, 1);
    sqlite.exec("ALTER TABLE book_volumes DROP COLUMN out_of_print; ALTER TABLE book_volumes DROP COLUMN sold_out; DELETE FROM bookshelf_migrations WHERE version>=17");
    bootstrapDatabase(sqlite); bootstrapDatabase(sqlite);
    expect(getBookDetail(1, 1)?.volumes).toMatchObject([
      { outOfPrint: null, stockCount: 1 }, { outOfPrint: null, stockCount: 0 }
    ]);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  });
  it("preserves v17 print status and leaves sold-out status unknown until refresh", () => {
    volume(1); volume(2, 1, 2);
    sqlite.exec("UPDATE book_volumes SET out_of_print=(id=1); ALTER TABLE book_volumes DROP COLUMN sold_out; DELETE FROM bookshelf_migrations WHERE version=18");
    bootstrapDatabase(sqlite); bootstrapDatabase(sqlite);
    expect(getBookDetail(1, 1)?.volumes).toMatchObject([
      { outOfPrint: true, soldOut: null }, { outOfPrint: false, soldOut: null }
    ]);
  });
  it("drops the actual v15 uniqueness constraint without losing its existing stock", () => {
    volume(1);
    sqlite.exec(`DELETE FROM bookshelf_migrations WHERE version>=16;
      CREATE UNIQUE INDEX ux_branchbook_book_branch ON branchbook(book, COALESCE(TRIM(branch),''));
      INSERT INTO branchbook(book,volume,branch,price) VALUES(1,1,'SEOUL','900');`);
    bootstrapDatabase(sqlite);
    sqlite.exec("INSERT INTO branchbook(book,book_volume_id,branch,price) VALUES(1,1,'SEOUL','1200')");
    expect(searchInventory(1, {}).items[0]?.offers.map(offer => offer.price)).toEqual(["900","1200"]);
  });
  it("seeds a v3 terminal run into owner completion history exactly once", () => {
    const prior = new BetterSqlite3(":memory:");
    try {
      bootstrapDatabase(prior);
      prior.exec("DROP TABLE stock_refresh_error; DROP TABLE stock_refresh_completion; DROP TABLE stock_refresh_log; DROP TABLE stock_refresh_job_target; DROP TABLE metadata_enrichment_job; DROP TABLE stock_refresh_run; DELETE FROM bookshelf_migrations WHERE version>=4; INSERT INTO member(id,username,password_hash,role) VALUES(1,'fixture-admin','test','USER'); UPDATE stock_refresh_job SET requested_by=1,status='COMPLETED',run_id='before-upgrade'");
      bootstrapDatabase(prior); bootstrapDatabase(prior);
      expect(prior.prepare("SELECT * FROM stock_refresh_completion").all()).toEqual([{owner_id:1,run_id:"before-upgrade"}]);
      expect(prior.prepare("SELECT role FROM member WHERE id=1").get()).toEqual({role:"USER"});
    } finally { prior.close(); }
  });
  it("adopts the last v6 run with exact timing and preserves existing failure data", () => {
    const prior = new BetterSqlite3(":memory:");
    try {
      bootstrapDatabase(prior);
      prior.exec(`DROP TABLE stock_refresh_error; DROP TABLE stock_refresh_run; DELETE FROM bookshelf_migrations WHERE version>=7;
        INSERT INTO member(id,username,password_hash,role) VALUES(1,'fixture-admin','test','ADMIN');
        INSERT INTO books(id,name,owner_id) VALUES(1,'keep',1);
        INSERT INTO book_volumes(id,book,volume) VALUES(1,1,1);
        INSERT INTO stock_refresh_log(owner_id,book_id,volume_id,run_id,status,code,message)
          VALUES(1,1,1,'prior-run','FAILED','ALADIN_TIMEOUT','keep failure');
        UPDATE stock_refresh_job SET requested_by=1,run_id='prior-run',status='COMPLETED',total=12,
          started_at='2026-11-02 12:00:00',finished_at='2026-11-02 12:01:05';`);
      const before=prior.prepare("SELECT * FROM stock_refresh_log").all();
      bootstrapDatabase(prior); bootstrapDatabase(prior);
      expect(prior.prepare("SELECT owner_id,run_id,status,total,started_at,finished_at FROM stock_refresh_run").all())
        .toEqual([{owner_id:1,run_id:'prior-run',status:'COMPLETED',total:12,started_at:'2026-11-02 12:00:00',finished_at:'2026-11-02 12:01:05'}]);
      expect(prior.prepare("SELECT * FROM stock_refresh_log").all()).toEqual(before);
      expect(prior.prepare("SELECT run_id,volume_id,code,message,resolved_at FROM stock_refresh_error").all())
        .toEqual([{run_id:"prior-run",volume_id:1,code:"ALADIN_TIMEOUT",message:"keep failure",resolved_at:null}]);
      expect(prior.pragma("foreign_key_check")).toEqual([]);
    } finally { prior.close(); }
  });
});

describe("owned queries and changes", () => {
  it.each(["%", "_", "!", "\\", "가나".normalize("NFD")])("searches literal and Unicode input %s", (search) => {
    expect(getBookList(1, { search }).items.map((book) => book.id)).toEqual([1]);
    expect(getOwnedBookOptions(1, search).map((book) => book.id)).toEqual([1]);
  });
  it("hides foreign books and rejects writes to another owner's book", async () => {
    expect(getBookDetail(1, 2)).toBeNull();
    expect(getBookTitle(1, 2)).toBeNull();
    expect(getBookTitle(1, 1)).toBe("가나 100%_!\\");
    await expect(addVolume(1, 2, { name: "new", seq: "1", isbn13: "", author: "", price: "", description: "", link: "", pubDate: "", coverUrl: "" })).rejects.toThrow();
  });
  it("uses volume rather than legacy seq and updates unambiguous stock links", async () => {
    volume(1); stock(1);
    expect(getBookDetail(1, 1)?.volumes[0]?.seq).toBe(1);
    await updateVolume(1, 1, 1, { name: "edited", seq: "2", isbn13: "9780000000001", author: "", price: "", description: "", link: "", pubDate: "", coverUrl: "" });
    expect(sqlite.prepare("SELECT volume, book_volume_id FROM branchbook WHERE id=1").get()).toEqual({ volume: 2, book_volume_id: 1 });
  });
  it("paginates inventory and matches literal search without revealing another owner", () => {
    volume(1); volume(2, 2);
    for (let id = 1; id <= 26; id++) stock(id, 1, 1);
    stock(27, 2, 2);
    const first = searchInventory(1, { query: "%_!", page: 1 });
    expect(first.total).toBe(26); expect(first.items).toHaveLength(24);
    expect(searchInventory(1, { query: "가나".normalize("NFD"), page: 2 }).items).toHaveLength(2);
    expect(first.items.every((row) => row.bookId === 1)).toBe(true);
  });
  it.each([undefined, "SEOUL", "ALADIN_DROPSHIPPING"])("sorts inventory by book name and numeric volume for branch %s", branch => {
    sqlite.prepare("UPDATE books SET name='나무 시리즈' WHERE id=1").run();
    sqlite.prepare("INSERT INTO books(id,name,owner_id) VALUES(3,?,1)").run("가게 시리즈".normalize("NFD"));
    for (const [id, book, number] of [[1, 1, 10], [2, 3, 2], [3, 1, 2], [4, 3, 1], [5, 1, 1], [6, 1, null]] as const) volume(id, book, number);
    volume(7, 2); stock(99, 2, 7);
    for (let id = 1; id <= 6; id++) {
      const target = sqlite.prepare("SELECT book,volume FROM book_volumes WHERE id=?").get(id) as {book:number;volume:number|null};
      stock(id, target.book, id, target.volume ?? 0);
      sqlite.prepare("UPDATE branchbook SET branch=?,grade=? WHERE id=?")
        .run(id === 1 ? "SEOUL" : id === 2 ? "ALADIN_DROPSHIPPING" : `OTHER-${id}`, target.book === 1 ? "A" : "Z", id);
    }
    const expected = [4, 2, 5, 3, 1, 6].filter(id => !branch || id === (branch === "SEOUL" ? 1 : 2)).map(id => `권 ${id}`);
    expect(searchInventory(1, { branch }).items.map(row => row.volumeName)).toEqual(expected);
    if (branch) expect(getBranchStocks(1, branch).map(row => row.volumeName)).toEqual(expected);
  });
  it("applies name sorting before inventory pagination and retains branch filters", () => {
    for (let index = 1; index <= 30; index++) {
      const id = index + 100;
      sqlite.prepare("INSERT INTO books(id,name,owner_id) VALUES(?,?,1)").run(id, `정렬 책 ${String(index).padStart(2, "0")}`);
      volume(id, id);
      stock(id, id, id);
      sqlite.prepare("UPDATE branchbook SET branch='SEOUL' WHERE id=?").run(id);
    }
    const first = searchInventory(1, { branch: "SEOUL", page: 1 });
    const second = searchInventory(1, { branch: "SEOUL", page: 2 });
    expect(first.total).toBe(30);
    expect([...first.items, ...second.items].map(row => row.bookName)).toEqual(Array.from({length:30}, (_, i) => `정렬 책 ${String(i + 1).padStart(2, "0")}`));
    expect(second.items).toHaveLength(6);
    expect(searchInventory(1, { branch: "ALADIN_DROPSHIPPING" }).total).toBe(0);
  });
  it("searches cached stock titles even when the current volume title differs", () => {
    volume(1); stock(1, 1, 1);
    sqlite.prepare("UPDATE books SET name='series' WHERE id=1").run();
    expect(searchInventory(1, { query: "100%_!" }).total).toBe(1);
  });
  it("searches owned volumes by ISBN while preserving canonical volume numbers", () => {
    volume(1); volume(2, 2);
    expect(searchOwnedVolumes(1, { query: "9780000000001" }).items).toEqual([
      expect.objectContaining({ bookId: 1, seq: 1, isbn13: "9780000000001" })
    ]);
    expect(searchOwnedVolumes(1, { query: "9780000000002" }).items).toEqual([]);
  });
});

describe("stock refresh logs and selected retries", () => {
  const offer = { branch: "SEOUL", branchName: "서울", grade: "상", title: "test", price: "2,000", bookLink: null, purchaseLink: null };
  function failure(id: number, owner = 1, book = 1) {
    sqlite.prepare("INSERT INTO stock_refresh_log(owner_id,book_id,volume_id,run_id,status,code,message) VALUES(?,?,?,?,'FAILED','FIXTURE','이전 실패')")
      .run(owner, book, id, `failed-${id}`);
  }
  it("records one run and only unresolved per-volume failures without exposing external credentials", async () => {
    for (let id = 1; id <= 6; id++) volume(id);
    volume(7, 2);
    sqlite.exec("UPDATE book_volumes SET isbn13=NULL WHERE id=1; UPDATE book_volumes SET isbn13='invalid' WHERE id=2");
    vi.mocked(lookupUsedStocks)
      .mockResolvedValueOnce({ successful: false, stocks: [], errorCode: "ALADIN_API_ERROR", errorMessage: "조회 거절 https://example.com/?ttbkey=private token=private" })
      .mockResolvedValueOnce({ successful: true, raw: {}, stocks: [offer], partial: true })
      .mockResolvedValueOnce({ successful: true, raw: {}, stocks: [] })
      .mockResolvedValueOnce({ successful: true, raw: {}, stocks: [offer] });
    jobs.requestStockRefresh(1); await jobs.processNextStockRefreshJob();
    const all = refreshLogs.getStockRefreshLogs(1, { status: "all" });
    expect(all.items).toEqual([]);
    expect(all.total).toBe(1);
    expect(all.runs).toMatchObject([{total:6,status:"COMPLETED",startedAt:expect.any(String),finishedAt:expect.any(String),durationSeconds:expect.any(Number)}]);
    const failures=refreshLogs.getStockRefreshLogs(1);
    expect(failures.items.map(item => [item.volumeId,item.code])).toEqual([[4,"STOCK_INCOMPLETE"],[3,"ALADIN_API_ERROR"],[2,"ISBN_INVALID"],[1,"ISBN_MISSING"]]);
    expect(failures.items[1]?.message).toBe("조회 거절 [외부 주소] token=[비밀값 제거]");
    expect(sqlite.prepare("SELECT DISTINCT status FROM stock_refresh_log").all()).toEqual([{status:"FAILED"}]);
    expect(refreshLogs.getStockRefreshLogs(1).total).toBe(4);
    expect(getStockRefreshProgress(1).pendingFailures).toBe(4);
    expect(refreshLogs.getStockRefreshLogs(2).items).toEqual([]);
  });
  it.each(["success", "empty", "failed", "partial"])("retries only selected volumes and preserves unrelated inventory after %s", async outcome => {
    volume(1); volume(2); volume(3, 2); stock(1, 1, 1); stock(2, 1, 2); stock(3, 2, 3);
    failure(1); failure(2); failure(3, 2, 2);
    const otherStocks = sqlite.prepare("SELECT * FROM branchbook WHERE id IN (2,3)").all();
    vi.mocked(lookupUsedStocks).mockResolvedValue(outcome === "failed"
      ? { successful: false, stocks: [], errorCode: "ALADIN_TIMEOUT", errorMessage: "응답 시간 초과" }
      : { successful: true, raw: {}, stocks: outcome === "empty" ? [] : [offer], partial: outcome === "partial" });
    expect(jobs.retryStockRefresh(1, [1, 1]).started).toBe(true);
    expect(sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all()).toEqual(otherStocks);
    expect(getStockRefreshProgress(1)).toMatchObject({ mode: "REFRESH_SELECTED", total: 1 });
    await jobs.processNextStockRefreshJob();
    expect(lookupUsedStocks).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT * FROM branchbook WHERE id IN (2,3)").all()).toEqual(otherStocks);
    const result = sqlite.prepare("SELECT price FROM branchbook WHERE book_volume_id=1").all();
    expect(result).toEqual(outcome === "success" ? [{ price: "2,000" }] : []);
    expect(refreshLogs.getStockRefreshFailureCount(1)).toBe(["success", "empty"].includes(outcome) ? 1 : 2);
    expect(refreshLogs.getStockRefreshFailureCount(2)).toBe(1);
    expect(refreshLogs.getStockRefreshLogs(1, { status: "all" }).total).toBe(1);
  });
  it("snapshots all unresolved eligible failures, rejects foreign selections, and keeps targets on a conflicting request", async () => {
    volume(1); volume(2); volume(3, 2); volume(4); failure(1); failure(2); failure(3, 2, 2); failure(4);
    sqlite.exec("UPDATE book_volumes SET ispurchased=1 WHERE id=2; UPDATE book_volumes SET noneedtobuy=1 WHERE id=4");
    expect(() => jobs.retryStockRefresh(1, [1, 3])).toThrow("선택한 권");
    expect(getStockRefreshProgress(1).status).toBe("IDLE");
    expect(jobs.retryStockRefresh(1).started).toBe(true);
    const before = sqlite.prepare("SELECT * FROM stock_refresh_job_target").all();
    expect(before).toEqual([{ job_id: 1, volume_id: 1 }]);
    expect(jobs.retryStockRefresh(2, [3]).started).toBe(false);
    expect(sqlite.prepare("SELECT * FROM stock_refresh_job_target").all()).toEqual(before);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, raw: {}, stocks: [] });
    await jobs.processNextStockRefreshJob();
    expect(refreshLogs.getFailedStockVolumeIds(1)).toEqual([]);
    expect(() => jobs.retryStockRefresh(1)).toThrow("갱신할 권이 없습니다");
  });
  it.each([false, true])("fences selected stock and log writes after cancellation, including a newer run: %s", async replacement => {
    volume(1); volume(2); stock(1, 1, 1); stock(2, 1, 2); failure(1);
    jobs.retryStockRefresh(1, [1]);
    vi.mocked(lookupUsedStocks).mockImplementationOnce(async () => {
      jobs.cancelStockRefresh(1, getStockRefreshProgress(1).runId!);
      if (replacement) jobs.retryStockRefresh(1, [2]);
      return { successful: true, raw: {}, stocks: [offer] };
    });
    await jobs.processNextStockRefreshJob();
    expect(refreshLogs.getStockRefreshLogs(1, { status: "all" }).total).toBe(replacement ? 2 : 1);
    expect(refreshLogs.getStockRefreshLogs(1).items).toMatchObject([{volumeId:1,code:"FIXTURE"}]);
    expect(refreshLogs.getStockRefreshLogs(1, {status:"all"}).runs.at(-1)?.status).toBe("CANCELLED");
    expect(sqlite.prepare("SELECT id FROM branchbook ORDER BY id").all()).toEqual(replacement ? [] : [{ id: 2 }]);
    expect(getStockRefreshProgress(1).status).toBe(replacement ? "QUEUED" : "CANCELLED");
  });
  it.each([
    ["ALADIN_COOKIE_INVALID", "만료"],
    ["ALADIN_COOKIE_UNREADABLE", ".aladin-worker-cookie.key"]
  ])("pauses on %s and keeps all targets for resume", async (errorCode, cause) => {
    for (let id=1; id<=12; id++) volume(id);
    jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: false, stocks: [], errorCode, errorMessage: cause });
    await jobs.processNextStockRefreshJob();
    const paused = getStockRefreshProgress(1);
    expect(paused).toMatchObject({ status: "PAUSED", processed: 0, fail: 0, total: 12, message: expect.stringContaining(cause) });
    expect(sqlite.prepare("SELECT COUNT(*) n FROM stock_refresh_job_target").get()).toEqual({ n: 12 });
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, stocks: [], raw: {} });
    jobs.changeStockPause(1, paused.runId!, "resume");
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({ status: "COMPLETED", processed: 12, fail: 0 });
  });
  it("logs a rate limited attempt and leaves unattempted failures eligible for the next retry", async () => {
    for (let id=1;id<=15;id++) { volume(id); failure(id); }
    stock(1,1,1);
    jobs.retryStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockRejectedValue(new AladinRateLimitError());
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({ status: "FAILED", processed: 10, fail: 10, pendingFailures: 15 });
    expect(refreshLogs.getStockRefreshLogs(1).items[0]).toMatchObject({ volumeId: 10, code: "ALADIN_RATE_LIMIT" });
    expect(lookupUsedStocks).toHaveBeenCalledTimes(10);
    expect(refreshLogs.getStockRefreshLogs(1).items.filter(item=>item.volumeId>10).every(item=>item.code==="FIXTURE")).toBe(true);
    expect(sqlite.prepare("SELECT id FROM branchbook").all()).toEqual([]);
    sqlite.exec("DELETE FROM book_volumes WHERE id=1");
    expect(refreshLogs.getStockRefreshLogs(1, { status: "all" }).total).toBe(1);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  });
});

describe("stock job lifecycle", () => {
  it("pauses a queued book search, can cancel it, and keeps its scope when resumed", async () => {
    volume(1); volume(2,2);
    jobs.requestBookStockSearch(1,1);
    const first=getStockRefreshProgress(1).runId!;
    jobs.changeStockPause(1,first,"pause");
    expect(() => jobs.deleteOwnerInventory(1)).toThrow();
    expect(await jobs.processNextStockRefreshJob()).toBe(false);
    jobs.cancelStockRefresh(1,first);
    expect(getStockRefreshProgress(1).status).toBe("CANCELLED");
    jobs.requestBookStockSearch(1,1);
    const second=getStockRefreshProgress(1).runId!;
    jobs.changeStockPause(1,second,"pause");
    jobs.changeStockPause(1,second,"resume");
    vi.mocked(lookupUsedStocks).mockResolvedValue({successful:true,stocks:[],raw:{}});
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({runId:second,status:"COMPLETED",total:1,processed:1,mode:"APPEND_BOOK"});
  });

  it("resumes the same snapshot after a pause without repeating completed volumes", async () => {
    for (let id=1; id<=13; id++) volume(id);
    sqlite.exec("UPDATE book_volumes SET isbn13=NULL WHERE id=1");
    jobs.requestStockRefresh(1);
    const runId = getStockRefreshProgress(1).runId!;
    const releases: Array<() => void> = [];
    vi.mocked(lookupUsedStocks).mockImplementation(async () => {
      await new Promise<void>(resolve => releases.push(resolve));
      return { successful: true, stocks: [], raw: {} };
    });
    const first = jobs.processNextStockRefreshJob();
    await vi.waitFor(() => expect(releases).toHaveLength(10));
    expect(() => jobs.changeStockPause(2, runId, "pause")).toThrow();
    expect(() => jobs.changeStockPause(1, "stale", "pause")).toThrow();
    jobs.changeStockPause(1, runId, "pause");
    releases.forEach(release => release());
    await first;
    expect(getStockRefreshProgress(1)).toMatchObject({ status: "PAUSED", processed: 1, fail: 1 });
    jobs.recoverInterruptedStockJob();
    expect(await jobs.processNextStockRefreshJob()).toBe(false);
    expect(jobs.requestStockRefresh(2).started).toBe(false);
    volume(14);
    jobs.changeStockPause(1, runId, "resume");
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, stocks: [], raw: {} });
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({ runId, status: "COMPLETED", total: 13, processed: 13, empty: 12, fail: 1 });
    expect(refreshLogs.getStockRunDetail(1, runId)).toMatchObject({ total: 1, pendingFailures: 1, items: [{ volumeId: 1, retryable: true }] });
    expect(() => refreshLogs.getStockRunDetail(2, runId)).toThrow();
    expect(jobs.claimStockErrorNotification(2,runId)).toBe(false);
    expect(jobs.claimStockErrorNotification(1,runId)).toBe(true);
    expect(jobs.claimStockErrorNotification(1,runId)).toBe(false);
  });

  it("retries only one run across all pages and keeps its historical error snapshots", async () => {
    for (let id=1; id<=28; id++) volume(id);
    sqlite.exec("UPDATE book_volumes SET isbn13=NULL");
    jobs.retryStockRefresh(1, [28]);
    await jobs.processNextStockRefreshJob();
    jobs.retryStockRefresh(1, Array.from({length:27}, (_,i) => i+1));
    await jobs.processNextStockRefreshJob();
    const runId = getStockRefreshProgress(1).runId!;
    expect(refreshLogs.getStockRunDetail(1,runId).items).toHaveLength(24);
    expect(refreshLogs.getStockRunDetail(1,runId,2).items).toHaveLength(3);
    expect(() => jobs.retryStockRefresh(1,[28],runId)).toThrow();
    sqlite.exec("UPDATE book_volumes SET name='수정한 제목',isbn13='9780000000193'");
    jobs.retryStockRefresh(1,undefined,runId);
    expect(getStockRefreshProgress(1).total).toBe(27);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful:true, stocks:[], raw:{} });
    await jobs.processNextStockRefreshJob();
    sqlite.exec("DELETE FROM book_volumes WHERE id=1");
    const exported = refreshLogs.getStockRunDetail(1,runId,1,true);
    expect(exported.items).toHaveLength(27);
    expect(exported.items.at(-1)).toMatchObject({volumeName:"권 1",isbn13:null,retryable:false,resolution:"RESOLVED",bookExists:true});
    expect(exported.items[0]?.resolution).toBe("RESOLVED");
    expect(exported.pendingFailures).toBe(0);
    expect(refreshLogs.getFailedStockVolumeIds(1)).toEqual([28]);
  });

  it("can retry the same run after another failure and never reopens a resolved historical error", async () => {
    volume(1);
    vi.mocked(lookupUsedStocks).mockResolvedValue({successful:false,stocks:[],errorMessage:"시간 초과"});
    jobs.requestStockRefresh(1);
    await jobs.processNextStockRefreshJob();
    const runId=getStockRefreshProgress(1).runId!;
    jobs.retryStockRefresh(1,undefined,runId);
    await jobs.processNextStockRefreshJob();
    expect(refreshLogs.getStockRunDetail(1,runId).pendingFailures).toBe(1);
    jobs.retryStockRefresh(1,undefined,runId);
    vi.mocked(lookupUsedStocks).mockResolvedValue({successful:true,stocks:[],raw:{}});
    await jobs.processNextStockRefreshJob();
    jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockResolvedValue({successful:false,stocks:[],errorMessage:"새 오류"});
    await jobs.processNextStockRefreshJob();
    expect(refreshLogs.getStockRunDetail(1,runId)).toMatchObject({pendingFailures:0,items:[{resolution:"RESOLVED"}]});
    expect(refreshLogs.getStockRefreshFailureCount(1)).toBe(1);
  });

  it("drains ten cancelled lookups without starting the remaining volumes or saving late results",async()=>{
    for(let id=1;id<=25;id++) volume(id);
    stock(1,1,1);
    const releases:Array<()=>void>=[];
    vi.mocked(lookupUsedStocks).mockImplementation(async()=>{
      await new Promise<void>(resolve=>releases.push(resolve));
      return {successful:true,stocks:[],raw:{}};
    });
    jobs.requestStockRefresh(1);
    let finished=false;
    const pending=jobs.processNextStockRefreshJob().then(()=>{finished=true;});
    await vi.waitFor(()=>expect(releases).toHaveLength(10));
    jobs.cancelStockRefresh(1,getStockRefreshProgress(1).runId!);
    releases.slice(0,9).forEach(release=>release());
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(finished).toBe(false);
    releases[9]!();await pending;
    expect(lookupUsedStocks).toHaveBeenCalledTimes(10);
    expect(sqlite.prepare("SELECT * FROM branchbook").all()).toEqual([]);
    expect(getStockRefreshProgress(1)).toMatchObject({status:"CANCELLED",processed:0});
    expect(refreshLogs.getStockRefreshLogs(1,{status:"all"}).runs).toMatchObject([{total:25,status:"CANCELLED"}]);
  });
  it("fills ten concurrent slots and counts out-of-order outcomes exactly once",async()=>{
    for(let id=1;id<=25;id++) volume(id);
    const releases:Array<()=>void>=[];
    let active=0,peak=0;
    const offer={branch:"SEOUL",branchName:"서울",grade:"상",title:"test",price:"2,000",bookLink:null,purchaseLink:null};
    vi.mocked(lookupUsedStocks).mockImplementation(async isbn=>{
      active++;peak=Math.max(peak,active);
      await new Promise<void>(resolve=>releases.push(resolve));
      active--;
      const id=Number(isbn.slice(-4));
      return id%3===0 ? {successful:false,stocks:[],errorCode:"ALADIN_TIMEOUT",errorMessage:"시간 초과"}
        : {successful:true,stocks:id%3===1?[offer]:[],raw:{}};
    });
    jobs.requestStockRefresh(1);
    const pending=jobs.processNextStockRefreshJob();
    await vi.waitFor(()=>expect(releases).toHaveLength(10));
    expect(active).toBe(10);
    releases[9]!();
    await vi.waitFor(()=>expect(releases).toHaveLength(11));
    expect(active).toBe(10); // Refill immediately without waiting for the whole first batch.
    releases.slice(0,9).reverse().forEach(release=>release());
    releases[10]!();
    await vi.waitFor(()=>expect(releases).toHaveLength(21));
    releases.slice(11,21).reverse().forEach(release=>release());
    await vi.waitFor(()=>expect(releases).toHaveLength(25));
    releases.slice(21).forEach(release=>release());
    await pending;
    expect(peak).toBe(10);expect(active).toBe(0);
    expect(getStockRefreshProgress(1)).toMatchObject({status:"COMPLETED",total:25,processed:25,success:9,empty:8,fail:8,percent:100});
    expect(refreshLogs.getStockRefreshLogs(1).total).toBe(8);
    expect(refreshLogs.getStockRefreshLogs(1,{status:"all"}).runs).toMatchObject([{total:25,status:"COMPLETED"}]);
    expect(sqlite.prepare("SELECT COUNT(*) n FROM branchbook").get()).toEqual({n:9});
  });
  it("keeps run totals and frozen elapsed time across subsequent jobs and book deletion", async () => {
    volume(1); volume(2);
    vi.mocked(lookupUsedStocks).mockImplementation(async () => {
      sqlite.exec("UPDATE stock_refresh_job SET started_at=datetime('now','-65 seconds') WHERE status='RUNNING'");
      return {successful:true,stocks:[],raw:{}};
    });
    jobs.requestStockRefresh(1); await jobs.processNextStockRefreshJob();
    const first=refreshLogs.getStockRefreshLogs(1,{status:"all"}).runs[0]!;
    expect(first).toMatchObject({total:2,status:"COMPLETED"});
    expect(first.durationSeconds).toBeGreaterThanOrEqual(65);
    expect(first.durationSeconds).toBeLessThan(70);
    expect(refreshLogs.getStockRefreshLogs(2,{status:"all"}).total).toBe(0);
    jobs.requestStockRefresh(1);
    jobs.cancelStockRefresh(1,getStockRefreshProgress(1).runId!);
    const logs=refreshLogs.getStockRefreshLogs(1,{status:"all"});
    expect(logs.runs).toHaveLength(2);
    expect(logs.runs[0]).toMatchObject({status:"CANCELLED",total:2,startedAt:null,finishedAt:expect.any(String),durationSeconds:null});
    expect(logs.runs[1]).toEqual(first);
    sqlite.exec("DELETE FROM books WHERE id=1");
    expect(refreshLogs.getStockRefreshLogs(1,{status:"all"}).runs).toEqual(logs.runs);
  });
  it("archives interrupted runs with an end time and preserves prior unresolved failures", () => {
    volume(1);
    jobs.requestStockRefresh(1);
    sqlite.exec("UPDATE stock_refresh_job SET status='RUNNING',started_at=datetime('now','-10 seconds')");
    jobs.recoverInterruptedStockJob();
    const run=refreshLogs.getStockRefreshLogs(1,{status:"all"}).runs[0]!;
    expect(run).toMatchObject({status:"FAILED",total:1,finishedAt:expect.any(String)});
    expect(run.durationSeconds).toBeGreaterThanOrEqual(10);
    jobs.recoverInterruptedStockJob();
    expect(refreshLogs.getStockRefreshLogs(1,{status:"all"}).total).toBe(1);
  });
  it("survives cancellation at claim time and processes the next job", async () => {
    volume(1); stock(1, 1, 1);
    jobs.requestStockRefresh(1);
    // Revoke the claim at the SQL boundary, before a separate SELECT can read it.
    sqlite.exec(`CREATE TEMP TRIGGER cancel_stock_claim AFTER UPDATE OF status ON stock_refresh_job
      WHEN OLD.status='QUEUED' AND NEW.status='RUNNING'
      BEGIN
        UPDATE stock_refresh_job SET status='CANCELLED',running=0,lock_token=NULL WHERE id=NEW.id;
      END`);
    try {
      await expect(jobs.processNextStockRefreshJob()).resolves.toBe(true);
      expect(getStockRefreshProgress(1)).toMatchObject({ status: "CANCELLED", running: false });
      expect(lookupUsedStocks).not.toHaveBeenCalled();
      expect(sqlite.prepare("SELECT COUNT(*) n FROM branchbook").get()).toEqual({ n: 0 });
    } finally {
      sqlite.exec("DROP TRIGGER cancel_stock_claim");
    }
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, raw: {}, stocks: [] });
    expect(jobs.requestStockRefresh(1).started).toBe(true);
    await expect(jobs.processNextStockRefreshJob()).resolves.toBe(true);
    expect(getStockRefreshProgress(1).status).toBe("COMPLETED");
  });
  it("cancels an accepted job without restoring cleared inventory and allows another run", async () => {
    volume(1); volume(2, 2); stock(1, 1, 1); stock(2, 2, 2);
    jobs.requestStockRefresh(1);
    const runId = getStockRefreshProgress(1).runId!;
    jobs.cancelStockRefresh(1, runId);
    expect(getStockRefreshProgress(1)).toMatchObject({ status: "CANCELLED", running: false, failed: false, completionId: runId });
    expect(sqlite.prepare("SELECT id FROM branchbook ORDER BY id").all()).toEqual([{ id: 2 }]);
    expect(await jobs.processNextStockRefreshJob()).toBe(false);
    jobs.cancelStockRefresh(1, runId);
    expect(jobs.requestStockRefresh(1).started).toBe(true);
    expect(() => jobs.cancelStockRefresh(1, runId)).toThrow("작업이 변경");
    expect(getStockRefreshProgress(1).status).toBe("QUEUED");
  });
  it("rejects cancellation by another owner and supports legacy jobs without a run ID", () => {
    jobs.requestStockRefresh(1);
    expect(() => jobs.cancelStockRefresh(2, getStockRefreshProgress(1).runId!)).toThrow("다른 계정");
    expect(getStockRefreshProgress(1).status).toBe("QUEUED");
    sqlite.exec("UPDATE stock_refresh_job SET run_id=NULL");
    jobs.cancelStockRefresh(1, null);
    expect(getStockRefreshProgress(1)).toMatchObject({ status: "CANCELLED", runId: null });
    expect(getStockRefreshProgress(1).completionId).toBeTruthy();
  });
  it.each([false, true])("fences an in-flight lookup after cancellation, including a replacement run: %s", async replacement => {
    volume(1); volume(2); volume(3); volume(4, 2); stock(4, 2, 4);
    const offer = { branch: "SEOUL", branchName: "서울", grade: "상", title: "test", price: "2,000", bookLink: null, purchaseLink: null };
    jobs.requestStockRefresh(1);
    const runId = getStockRefreshProgress(1).runId!;
    const releases:Array<()=>void>=[];
    vi.mocked(lookupUsedStocks).mockImplementation(async()=>{
      await new Promise<void>(resolve=>releases.push(resolve));
      return {successful:true,raw:{},stocks:[offer]};
    });
    const pending=jobs.processNextStockRefreshJob();
    await vi.waitFor(()=>expect(releases).toHaveLength(3));
    releases[0]!();
    await vi.waitFor(()=>expect(getStockRefreshProgress(1).processed).toBe(1));
    jobs.cancelStockRefresh(1,runId);
    if(replacement) jobs.requestStockRefresh(1);
    releases.slice(1).forEach(release=>release());
    await pending;
    expect(lookupUsedStocks).toHaveBeenCalledTimes(3);
    expect(getStockRefreshProgress(1)).toMatchObject({ status: replacement ? "QUEUED" : "CANCELLED", completionId: runId });
    expect(sqlite.prepare("SELECT book_volume_id FROM branchbook ORDER BY book_volume_id").all()).toEqual(replacement ? [{ book_volume_id: 4 }] : [{ book_volume_id: 1 }, { book_volume_id: 4 }]);
    expect(sqlite.prepare("SELECT SUM(stock_count) stock_count,SUM(total_amount) total_amount FROM branch_inventory_summary").get()).toEqual(replacement ? { stock_count: 1, total_amount: 1000 } : { stock_count: 2, total_amount: 3000 });
    expect(sqlite.prepare("SELECT lock_token FROM stock_refresh_job").get()).toEqual({ lock_token: null });
  });
  it("retains each owner's completed run after another owner reuses the singleton", async () => {
    volume(1); volume(2, 2);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful:true,raw:{},stocks:[] });
    expect(getStockRefreshProgress(1).completionId).toBeNull();
    jobs.requestStockRefresh(1); const a = getStockRefreshProgress(1).runId;
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1).completionId).toBe(a);
    jobs.requestStockRefresh(2); const b = getStockRefreshProgress(2).runId;
    expect(getStockRefreshProgress(1)).toMatchObject({status:"QUEUED",completionId:a,total:0});
    expect(getStockRefreshProgress(1).runId).toBeUndefined();
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({status:"IDLE",completionId:a,total:0});
    expect(getStockRefreshProgress(2)).toMatchObject({status:"COMPLETED",completionId:b});
    expect(a).not.toBe(b);
    jobs.requestStockRefresh(1); sqlite.exec("UPDATE stock_refresh_job SET mode='INVALID'");
    const failed = getStockRefreshProgress(1).runId;
    await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({status:"FAILED",completionId:failed});
    expect(failed).not.toBe(a);
    expect(getStockRefreshProgress(2).completionId).toBe(b);
    jobs.deleteOwnerInventory(1);
    expect(getStockRefreshProgress(1).completionId).not.toBe(failed);
  });
  it("retains interrupted owner completion through later jobs", async () => {
    sqlite.exec("UPDATE stock_refresh_job SET status='RUNNING',running=1,requested_by=1,run_id='interrupted-run'");
    jobs.recoverInterruptedStockJob();
    expect(getStockRefreshProgress(1)).toMatchObject({status:"FAILED",completionId:"interrupted-run"});
    jobs.requestStockRefresh(2); await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({status:"IDLE",completionId:"interrupted-run"});
  });
  it("clears inventory on queue admission and skips deletion on duplicate requests", () => {
    volume(1); stock(1, 1, 1);
    expect(jobs.requestStockRefresh(1).started).toBe(true);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM branchbook").get()).toEqual({ n: 0 });
    stock(2, 1, 1);
    expect(jobs.requestStockRefresh(1).started).toBe(false);
    expect(sqlite.prepare("SELECT id FROM branchbook").all()).toEqual([{ id: 2 }]);
  });
  it("leaves inventory empty when rate limiting occurs after queueing", async () => {
    volume(1); stock(1, 1, 1); jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful:false, stocks:[], errorMessage:"429 호출 제한" });
    await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM branchbook").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT status FROM stock_refresh_job").get()).toEqual({ status: "FAILED" });
  });
  it("clears a zero-target owner's stale stock while retaining other owners", async () => {
    volume(1); volume(2, 2); stock(1, 1, 1); stock(2, 2, 2);
    sqlite.prepare("UPDATE book_volumes SET ispurchased=1 WHERE book=1").run();
    jobs.requestStockRefresh(1); await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT book FROM branchbook").all()).toEqual([{ book: 2 }]);
    expect(sqlite.prepare("SELECT status FROM stock_refresh_job").get()).toEqual({ status: "COMPLETED" });
    expect(lookupUsedStocks).not.toHaveBeenCalled();
  });
  it("counts a rate-limited target and rebuilds summaries after failure", async () => {
    volume(1); volume(2); jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockResolvedValueOnce({ successful: true, raw: {}, stocks: [
      { branch: "SEOUL", branchName: "서울", grade: "상", price: "1,000", title: "test", bookLink: null, purchaseLink: null },
      { branch: "SEOUL", branchName: "서울점", grade: "중", price: "2,000", title: "test", bookLink: null, purchaseLink: null }
    ] }).mockRejectedValueOnce(new AladinRateLimitError());
    await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT status,processed,success,fail FROM stock_refresh_job").get()).toEqual({ status: "FAILED", processed: 2, success: 1, fail: 1 });
    expect(sqlite.prepare("SELECT stock_count,total_amount FROM branch_inventory_summary").get()).toEqual({ stock_count: 1, total_amount: 1000 });
  });
  it("marks an interrupted job failed and restores summary data", () => {
    volume(1); stock(1, 1, 1); sqlite.prepare("UPDATE stock_refresh_job SET status='RUNNING',running=1").run();
    jobs.recoverInterruptedStockJob();
    expect(sqlite.prepare("SELECT status,running FROM stock_refresh_job").get()).toEqual({ status: "FAILED", running: 0 });
    expect(sqlite.prepare("SELECT stock_count FROM branch_inventory_summary").get()).toEqual({ stock_count: 1 });
  });
});

describe("book-scoped stock refresh", () => {
  const offer = { branch: "SEOUL", branchName: "서울", grade: "상", title: "new", price: "9,000",
    bookLink: "https://www.aladin.co.kr/list", purchaseLink: "https://www.aladin.co.kr/offer/a" };
  it("keeps out-of-print editions searchable with and without offers, scoped to purchase targets", async () => {
    volume(1); volume(2, 1, 2); volume(3, 2); volume(4, 1, 4);
    sqlite.exec("UPDATE book_volumes SET out_of_print=1, ispurchased=1 WHERE id=4; UPDATE book_volumes SET out_of_print=1 WHERE id=3");
    vi.mocked(lookupUsedStocks)
      .mockResolvedValueOnce({ successful: true, raw: {}, stocks: [offer], outOfPrint: true })
      .mockResolvedValueOnce({ successful: true, raw: {}, stocks: [], outOfPrint: true });
    jobs.requestBookStockSearch(1, 1); await jobs.processNextStockRefreshJob();
    expect(getStockRefreshProgress(1)).toMatchObject({ success: 1, empty: 1, fail: 0 });
    expect(searchInventory(1, {}).items).toMatchObject([{ outOfPrint: 1, price: "9,000" }]);
    expect(getBookDetail(1, 1)?.volumes.slice(0, 2)).toMatchObject([
      { outOfPrint: true, stockCount: 1, isPurchased: false }, { outOfPrint: true, stockCount: 0, noNeedToBuy: false }
    ]);
    expect(searchOwnedVolumes(1, { unavailableTargets: true }).items.map(v => v.id)).toEqual([2, 1]);
    expect(searchOwnedVolumes(1, { query: "9780000000002", unavailableTargets: true }).items).toMatchObject([{ id: 2 }]);
  });
  it.each([null, "", "9780590353427"])("finds seller stock by ISBN10 and prefers ISBN13 for display (%s)", isbn13 => {
    volume(1); stock(1, 1, 1);
    const query = "059035342X";
    const branch = "ALADIN_SELLER_456";
    sqlite.prepare("UPDATE book_volumes SET sold_out=1, isbn=?, isbn13=? WHERE id=1").run(query, isbn13);
    sqlite.prepare("UPDATE branchbook SET branch=? WHERE id=1").run(branch);
    const expected = { isbn13: isbn13 || query, soldOut: 1 };
    expect(searchOwnedVolumes(1, { query, unavailableTargets: true }).items).toMatchObject([expected]);
    expect(searchInventory(1, { query }).items).toMatchObject([expected]);
    expect(searchInventory(1, { query, branch }).items).toMatchObject([expected]);
    expect(getBranchStocks(1, branch)).toMatchObject([expected]);
    expect(searchInventory(2, { query }).total).toBe(0);
  });
  it("lists sold-out volumes without offers and clears the previous badge on status changes", async () => {
    volume(1);
    for (const [outOfPrint, soldOut] of [[false, true], [true, false], [false, true], [false, false]] as const) {
      vi.mocked(lookupUsedStocks).mockResolvedValueOnce({ successful: true, stocks: [], raw: {}, outOfPrint, soldOut });
      jobs.requestBookStockSearch(1, 1); await jobs.processNextStockRefreshJob();
      expect(getBookDetail(1, 1)?.volumes[0]).toMatchObject({ outOfPrint, soldOut, stockCount: 0 });
      expect(searchOwnedVolumes(1, { unavailableTargets: true }).total).toBe(outOfPrint || soldOut ? 1 : 0);
    }
  });
  it("preserves the last confirmed status until the listing explicitly changes", async () => {
    volume(1);
    vi.mocked(lookupUsedStocks)
      .mockResolvedValueOnce({ successful: true, stocks: [], raw: {}, outOfPrint: true })
      .mockResolvedValueOnce({ successful: false, stocks: [], errorMessage: "시간 초과" })
      .mockResolvedValueOnce({ successful: true, stocks: [], raw: {}, outOfPrint: null })
      .mockResolvedValueOnce({ successful: true, stocks: [], raw: {}, outOfPrint: false });
    for (const expected of [true, true, true, false]) {
      jobs.requestStockRefresh(1); await jobs.processNextStockRefreshJob();
      expect(getBookDetail(1, 1)?.volumes[0]?.outOfPrint).toBe(expected);
    }
  });
  it("rejects foreign books before queueing or external calls", () => {
    expect(() => jobs.requestBookStockSearch(1, 2)).toThrow("책");
    expect(() => jobs.requestBookStockSearch(1, 999)).toThrow("책");
    expect(sqlite.prepare("SELECT status FROM stock_refresh_job").get()).toEqual({ status: "IDLE" });
    expect(lookupUsedStocks).not.toHaveBeenCalled();
  });
  it("replaces matched legacy rows with current offers and prices on each scoped refresh", async () => {
    sqlite.prepare("INSERT INTO books(id,name,owner_id) VALUES(3,'same owner other book',1)").run();
    volume(1); volume(2, 1, 2); volume(3, 1, 3); volume(4, 3); volume(5, 2);
    sqlite.prepare("UPDATE book_volumes SET ispurchased=1 WHERE id=2").run();
    sqlite.prepare("UPDATE book_volumes SET noneedtobuy=1 WHERE id=3").run();
    stock(1, 1, null); stock(2, 1, 2, 2); stock(3, 3, 4); stock(4, 2, 5);
    sqlite.prepare("UPDATE branchbook SET grade=?,booklink=?,purchaseurl=? WHERE id=1").run(offer.grade, offer.bookLink, offer.purchaseLink);
    const unrelated = sqlite.prepare("SELECT * FROM branchbook WHERE id IN (3,4) ORDER BY id").all();
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, raw: {}, stocks: [offer, { ...offer, price: "2,000", purchaseLink: "https://www.aladin.co.kr/offer/b" }] });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(jobs.requestBookStockSearch(1, 1).started).toBe(true);
      expect(sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all()).toEqual(unrelated);
      expect(jobs.requestStockRefresh(1).started).toBe(false);
      await jobs.processNextStockRefreshJob();
      expect(sqlite.prepare("SELECT * FROM branchbook WHERE id<=4 ORDER BY id").all()).toEqual(unrelated);
      expect(sqlite.prepare("SELECT price FROM branchbook WHERE book=1 ORDER BY price").all())
        .toEqual([{ price: "2,000" }, { price: "9,000" }]);
      expect(sqlite.prepare("SELECT status,mode,scope_book_id,total,processed FROM stock_refresh_job").get())
        .toEqual({ status: "COMPLETED", mode: "APPEND_BOOK", scope_book_id: 1, total: 1, processed: 1 });
    }
    expect(vi.mocked(lookupUsedStocks).mock.calls.map(([isbn]) => isbn)).toEqual(["9780000000001", "9780000000001"]);
    expect(sqlite.prepare("SELECT SUM(stock_count) stock_count FROM branch_inventory_summary").get()).toEqual({ stock_count: 3 });
  });
  it.each(["empty", "failed", "partial", "network"])("applies the verified snapshot when lookup is %s", async mode => {
    volume(1); volume(2, 2); stock(1, 1, 1); stock(2, 2, 2);
    const before = sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all();
    if (mode === "network") vi.mocked(lookupUsedStocks).mockRejectedValue(new TypeError("network"));
    else if (mode === "failed") vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: false, stocks: [], errorMessage: "upstream failed" });
    else vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, raw: {}, stocks: mode === "empty" ? [] : [offer], partial: mode === "partial" });
    jobs.requestBookStockSearch(1, 1); await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all()).toEqual(before.slice(1));
    expect(sqlite.prepare("SELECT success,empty,fail FROM stock_refresh_job").get()).toEqual({ success: 0, empty: mode === "empty" ? 1 : 0, fail: mode === "empty" ? 0 : 1 });
  });
  it("clears book inventory even when there are no eligible volumes", async () => {
    volume(1); stock(1, 1, 1);
    sqlite.prepare("UPDATE book_volumes SET ispurchased=1 WHERE id=1").run();
    jobs.requestBookStockSearch(1, 1);
    expect(sqlite.prepare("SELECT * FROM branchbook").all()).toEqual([]);
    await jobs.processNextStockRefreshJob();
    expect(lookupUsedStocks).not.toHaveBeenCalled();
  });
  it.each(["deleted", "transferred"])("never falls back to a global refresh after the queued book is %s", async change => {
    volume(1); volume(2, 2); stock(1, 1, 1); stock(2, 2, 2);
    jobs.requestBookStockSearch(1, 1);
    if (change === "deleted") sqlite.prepare("DELETE FROM books WHERE id=1").run();
    else if (change === "transferred") sqlite.prepare("UPDATE books SET owner_id=2 WHERE id=1").run();
    const before = sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all();
    await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all()).toEqual(before);
    expect(sqlite.prepare("SELECT status FROM stock_refresh_job").get()).toEqual({ status: "FAILED" });
    expect(lookupUsedStocks).not.toHaveBeenCalled();
  });
  it("commits a completed volume even when a later volume hits the rate limit", async () => {
    volume(1); volume(2); volume(3, 2); stock(1, 1, 1); stock(2, 2, 3);
    const before = sqlite.prepare("SELECT * FROM branchbook ORDER BY id").all();
    vi.mocked(lookupUsedStocks).mockResolvedValueOnce({ successful: true, raw: {}, stocks: [offer] }).mockRejectedValueOnce(new AladinRateLimitError());
    jobs.requestBookStockSearch(1, 1); await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT * FROM branchbook WHERE id<=2 ORDER BY id").all()).toEqual(before.slice(1));
    expect(sqlite.prepare("SELECT price FROM branchbook WHERE book_volume_id=1").get()).toEqual({ price: offer.price });
    expect(sqlite.prepare("SELECT status,processed,success,fail FROM stock_refresh_job").get()).toEqual({ status: "FAILED", processed: 2, success: 1, fail: 1 });
  });
});

describe("Aladin multi-page selection", () => {
  const request = { query: "series", targetBookId: 1, seriesName: "series", sideStory: false,
    selection: [{ page: 1, key: "9780000000001" }, { page: 2, key: "9780000000003" }, { page: 2, key: "9780000000002" }] };
  it("refetches pages and preserves stable search order when publication dates are missing", async () => {
    vi.mocked(searchAladinBooks).mockImplementation(async (input: unknown) => {
      const { page } = input as { page: number };
      return { page, pageSize: 20, totalResults: 40,
        items: page === 2 ? [item("9780000000002"), item("9780000000003")] : [item("9780000000001")] };
    });
    const result = await importAladinSelection(1, request);
    expect(result.count).toBe(3);
    expect(sqlite.prepare("SELECT isbn13,volume FROM book_volumes ORDER BY id").all()).toEqual([
      { isbn13: "9780000000001", volume: 1 }, { isbn13: "9780000000002", volume: 2 }, { isbn13: "9780000000003", volume: 3 }
    ]);
  });
  it.each([false, true])("numbers by publication date across pages when manual=%s", async (manual) => {
    vi.mocked(searchAladinBooks).mockImplementation(async (input: unknown) => {
      const { page } = input as { page: number };
      return { page, pageSize: 20, totalResults: 40, items: page === 2 ? [
        { ...item("9780000000002"), pubDate: "2026-07-31" },
        { ...item("9780000000003"), pubDate: "2026-03-20" }
      ] : [{ ...item("9780000000001"), pubDate: "2026-05-29" }] };
    });
    if (manual) await createManualBook(1, { book: { name: "series", author: "", description: "", type: "", totalVolume: "", coverUrl: "" }, direct: false, targetBookId: 1, selection: request.selection });
    else await importAladinSelection(1, request);
    expect(sqlite.prepare("SELECT isbn13,volume FROM book_volumes WHERE book=1 ORDER BY volume").all()).toEqual([
      { isbn13: "9780000000003", volume: 1 }, { isbn13: "9780000000001", volume: 2 }, { isbn13: "9780000000002", volume: 3 }
    ]);
  });
  it("starts at four after three regular volumes and ignores side stories", async () => {
    volume(1, 1, 1); volume(2, 1, 2); volume(3, 1, 3); volume(4, 1, null);
    expect(getOwnedBookOptions(1)[0]?.nextVolume).toBe(4);
    vi.mocked(searchAladinBooks).mockResolvedValue({ page: 1, pageSize: 20, totalResults: 2, items: [
      { ...item("9781111111112"), pubDate: "2026-07-31" }, { ...item("9781111111111"), pubDate: "2026-03-20" }
    ] });
    await importAladinSelection(1, { ...request, selection: [{ page: 1, key: "9781111111112" }, { page: 1, key: "9781111111111" }] });
    expect(sqlite.prepare("SELECT isbn13,volume FROM book_volumes WHERE isbn13 LIKE '978111%' ORDER BY volume").all()).toEqual([
      { isbn13: "9781111111111", volume: 4 }, { isbn13: "9781111111112", volume: 5 }
    ]);
  });
  it("rejects a missing selection before creating any rows", async () => {
    vi.mocked(searchAladinBooks).mockImplementation(async (input: unknown) => ({ page: (input as { page: number }).page, pageSize: 20, totalResults: 40, items: [item("9780000000002")] }));
    await expect(importAladinSelection(1, { ...request, targetBookId: null })).rejects.toThrow("변경");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM book_volumes").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM books").get()).toEqual({ n: 2 });
  });
  it("rejects a foreign target before calling the external service", async () => {
    await expect(importAladinSelection(1, { ...request, targetBookId: 2 })).rejects.toThrow();
    expect(searchAladinBooks).not.toHaveBeenCalled();
  });
});

describe("auth and backup compatibility", () => {
  it("reads an expired session without attempting a Server Component cookie mutation", async () => {
    expect(await getCurrentUser()).toBeNull(); expect(cookieDelete).not.toHaveBeenCalled();
  });
  it("enforces disabled registration at the action boundary", async () => {
    await expect(signupAction(new FormData())).rejects.toThrow("REDIRECT:/login");
  });
  it("accepts legacy SHA-256 and BCrypt while rejecting a wrong password", async () => {
    const password = "fixture-only-password";
    const legacy = createHash("sha256").update(password).digest("hex");
    expect(await verifyPassword(password, legacy)).toBe(true);
    expect(await verifyPassword("wrong", legacy)).toBe(false);
    const bcrypt = await hashPassword(password);
    expect(await verifyPassword(password, `{bcrypt}${bcrypt}`)).toBe(true);
  });
  it("exports only owned records and imports them into the current owner's scope", async () => {
    volume(1); volume(2, 2);
    const exported = await exportExcelBackup(1, "fixture-admin");
    const imported = await importExcelBackup(2, new File([new Uint8Array(exported)], "backup.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    expect(imported.volumesCreated).toBe(1);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM books WHERE owner_id=1").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM book_volumes bv JOIN books b ON b.id=bv.book WHERE b.owner_id=2").get()).toEqual({ n: 2 });
  });
});


describe("Java-compatible manual book registration", () => {
  const book = { name: "직접 정한 제목", author: "직접 정한 저자", description: "직접 쓴 설명", type: "내 분류", totalVolume: "전 30권", coverUrl: "" };
  const selected = [{ page: 1, key: "9781111111111" }, { page: 1, key: "9781111111112", sideStory: true }, { page: 1, key: "9781111111113" }];
  function search() {
    vi.mocked(searchAladinBooks).mockResolvedValue({ page: 1, pageSize: 20, totalResults: 3, items: selected.map((entry) => ({ ...item(entry.key), author: "검색 저자", categoryName: "검색 분류" })) });
  }
  it("preserves entered metadata and numbers each selected side story independently", async () => {
    search();
    const result = await createManualBook(1, { book, direct: false, targetBookId: null, selection: selected });
    expect(sqlite.prepare("SELECT name,author,description,type,totalvolume FROM books WHERE id=?").get(result.bookId))
      .toEqual({ name: book.name, author: book.author, description: book.description, type: book.type, totalvolume: book.totalVolume });
    expect(sqlite.prepare("SELECT volume FROM book_volumes WHERE book=? ORDER BY id").all(result.bookId)).toEqual([{ volume: 1 }, { volume: null }, { volume: 2 }]);
    expect(getManualBookCategories()).toContain(book.type);
  });
  it("appends after MAX(volume), ignoring seq and specials, without changing existing metadata", async () => {
    volume(1, 1, 4); volume(2, 1, null);
    sqlite.prepare("UPDATE books SET type='기존 분류',totalvolume='전 12권' WHERE id=1").run();
    expect(getOwnedBookOptions(1)[0]).toMatchObject({ id: 1, nextVolume: 5, type: "기존 분류" });
    search();
    await createManualBook(1, { book, direct: false, targetBookId: 1, selection: selected });
    expect(sqlite.prepare("SELECT volume FROM book_volumes WHERE book=1 ORDER BY id").all()).toEqual([{ volume: 4 }, { volume: null }, { volume: 5 }, { volume: null }, { volume: 6 }]);
    expect(sqlite.prepare("SELECT name,type,totalvolume FROM books WHERE id=1").get()).toEqual({ name: "가나 100%_!\\", type: "기존 분류", totalvolume: "전 12권" });
  });
  it("allows explicit direct registration without Aladin configuration or calls", async () => {
    const result = await createManualBook(1, { book, direct: true, targetBookId: null, selection: [] });
    expect(result.count).toBe(0); expect(searchAladinBooks).not.toHaveBeenCalled();
    await expect(createManualBook(1, { book, direct: true, targetBookId: 1, selection: [] })).rejects.toThrow("새 책");
  });
  it("allows a series-only fallback only after a fresh empty search and only for a new book", async () => {
    vi.mocked(searchAladinBooks).mockResolvedValue({ page: 1, pageSize: 20, totalResults: 0, items: [] });
    expect((await createManualBook(1, { book, direct: false, targetBookId: null, selection: [] })).count).toBe(0);
    await expect(createManualBook(1, { book, direct: false, targetBookId: 1, selection: [] })).rejects.toThrow("항목");
    search();
    await expect(createManualBook(1, { book, direct: false, targetBookId: null, selection: [] })).rejects.toThrow("항목");
  });
  it("rejects a foreign target and an unavailable Aladin search before writing", async () => {
    await expect(createManualBook(1, { book, direct: false, targetBookId: 2, selection: selected })).rejects.toThrow();
    expect(searchAladinBooks).not.toHaveBeenCalled();
    vi.mocked(searchAladinBooks).mockRejectedValue(new Error("알라딘 조회 실패"));
    await expect(createManualBook(1, { book, direct: false, targetBookId: null, selection: [] })).rejects.toThrow("조회 실패");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM books").get()).toEqual({ n: 2 });
  });
  it("marks only the current owner's ISBNs and rejects duplicates at registration", async () => {
    volume(1); volume(2, 2);
    const result = { page: 1, pageSize: 20, totalResults: 2, items: [item("9780000000001"), item("9780000000002")] };
    expect((await withOwnership(1, result)).items.map((entry) => entry.owned)).toEqual([true, false]);
    vi.mocked(searchAladinBooks).mockResolvedValue(result);
    await expect(createManualBook(1, { book, direct: false, targetBookId: null, selection: [{ page: 1, key: "9780000000001" }] })).rejects.toThrow("이미 등록");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM books").get()).toEqual({ n: 2 });
  });
});


describe("canary audit inventory regressions", () => {
  const edit = { name: "edited", seq: "2", isbn13: "9780000000001", author: "", price: "", description: "", link: "", pubDate: "", coverUrl: "" };
  const offer = { branch: "SEOUL", branchName: "서울", grade: "상", title: "test",
    bookLink: "https://www.aladin.co.kr/branch/list", purchaseLink: "https://www.aladin.co.kr/offer/a", price: "4,000" };

  it.each(["9781111111111", ""])("invalidates both stable and uniquely linked legacy stocks when ISBN becomes %s", async (isbn13) => {
    volume(1); volume(2, 2); stock(1, 1, 1); stock(2, 1, null); stock(3, 2, 2);
    sqlite.exec("UPDATE book_volumes SET out_of_print=0, sold_out=1 WHERE id=1");
    await updateVolume(1, 1, 1, { ...edit, isbn13 });
    expect(getBookDetail(1, 1)?.volumes[0]).toMatchObject({ outOfPrint: null, soldOut: null });
    expect(sqlite.prepare("SELECT id FROM branchbook ORDER BY id").all()).toEqual([{ id: 3 }]);
  });
  it("does not guess which duplicate-volume legacy stock belongs to an edited ISBN", async () => {
    volume(1); volume(2, 1, 1); stock(1, 1, 1); stock(2, 1, null); stock(3, 1, 2);
    await updateVolume(1, 1, 1, { ...edit, isbn13: "9781111111111" });
    expect(sqlite.prepare("SELECT id,book_volume_id FROM branchbook ORDER BY id").all()).toEqual([
      { id: 2, book_volume_id: null }, { id: 3, book_volume_id: 2 }
    ]);
  });
  it("keeps same-ISBN inventory and rolls back rejected duplicate ISBN edits", async () => {
    volume(1); volume(2, 1, 3); stock(1, 1, 1);
    await expect(updateVolume(1, 1, 1, { ...edit, isbn13: "9780000000002" })).rejects.toThrow();
    expect(sqlite.prepare("SELECT book_volume_id,volume FROM branchbook").get()).toEqual({ book_volume_id: 1, volume: 1 });
    await updateVolume(1, 1, 1, edit);
    expect(sqlite.prepare("SELECT book_volume_id,volume FROM branchbook").get()).toEqual({ book_volume_id: 1, volume: 2 });
  });
  it("keeps all offers per volume across series refreshes, retries and Excel re-import", async () => {
    volume(1); volume(2, 1, 2);
    const listed = (id: number, grade: string, price: string) => ({ ...offer, grade, price, purchaseLink: `/shop/wproduct.aspx?ItemId=${id}` });
    const first = [listed(11,"상","4,000"), listed(12,"최상","5,000"), listed(13,"상","4,000")];
    const second = listed(21,"중","2,000");
    vi.mocked(lookupUsedStocks).mockImplementation(async isbn => ({
      successful: true, raw: {}, stocks: isbn.endsWith("1") ? first : [second]
    }));
    jobs.requestStockRefresh(1);
    await jobs.processNextStockRefreshJob();
    const snapshot = () => searchInventory(1, { branch: "SEOUL" }).items.map(card => card.offers.map(row => row.purchaseUrl));
    expect(snapshot()).toEqual([[first[0]!.purchaseLink, first[2]!.purchaseLink, first[1]!.purchaseLink], [second.purchaseLink]]);
    expect(getBranchInventory(1)).toMatchObject([{stockCount: 2, pricedCount: 2, totalAmount: 6000}]);
    const before = snapshot();
    const backup = await exportExcelBackup(1, "fixture-admin");
    await importExcelBackup(1, new File([new Uint8Array(backup)], "stock.xlsx"));
    expect(snapshot()).toEqual(before);
    jobs.retryStockRefresh(1, [1]);
    await jobs.processNextStockRefreshJob();
    expect(snapshot()).toEqual(before);
  });
  it("chooses the minimum price for indistinguishable summaries in either order", async () => {
    volume(1);
    for (const prices of [["4,000", "9,000"], ["9,000", "4,000"]]) {
      jobs.requestStockRefresh(1);
      vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, raw: {}, stocks: prices.map((price) => ({ ...offer, price, purchaseLink: offer.bookLink })) });
      await jobs.processNextStockRefreshJob();
      expect(sqlite.prepare("SELECT price FROM branchbook").all()).toEqual([{ price: "4,000" }]);
    }
  });
  it("does not save prices or report success for a partial lookup", async () => {
    volume(1); jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockResolvedValue({ successful: true, partial: true, raw: {}, stocks: [{ ...offer, price: null, verified: false }] });
    await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM branchbook").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT success,empty,fail FROM stock_refresh_job").get()).toEqual({ success: 0, empty: 0, fail: 1 });
  });
  it("fences a superseded worker after its external lookup, before any result or summary write", async () => {
    volume(1); jobs.requestStockRefresh(1);
    vi.mocked(lookupUsedStocks).mockImplementationOnce(async () => {
      sqlite.prepare("UPDATE stock_refresh_job SET lock_token='replacement-worker',message='replacement' WHERE id=1").run();
      sqlite.prepare("INSERT INTO branch_inventory_summary(branch,branch_name,stock_count) VALUES ('NEW','new-job',7)").run();
      return { successful: true, raw: {}, stocks: [offer] };
    });
    await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM branchbook").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT status,lock_token,message FROM stock_refresh_job").get()).toEqual({ status: "RUNNING", lock_token: "replacement-worker", message: "replacement" });
    expect(sqlite.prepare("SELECT stock_count FROM branch_inventory_summary").all()).toEqual([{ stock_count: 7 }]);
    expect(sqlite.prepare("SELECT * FROM stock_refresh_completion").all()).toEqual([]);
  });
});

describe('full refresh inventory reset',()=>{
  it('saves complete results and records failed or partial targets in the job history',async()=>{
    for(let id=1;id<=4;id++){volume(id,1,id);stock(id,1,id,id);}
    volume(5,2,1);stock(5,2,5,1);
    vi.mocked(lookupUsedStocks).mockImplementation(async isbn=>{
      if(isbn.endsWith('0001')) return {successful:true,stocks:[{branch:'NEW',branchName:'새 지점',price:'2000',grade:'상',title:'신규',bookLink:null,purchaseLink:null}],raw:null};
      if(isbn.endsWith('0002')) return {successful:true,stocks:[],raw:null};
      if(isbn.endsWith('0003')) return {successful:false,stocks:[],errorCode:'ALADIN_FORMAT_CHANGED',errorMessage:'페이지 구조 변경'};
      return {successful:true,stocks:[],partial:true,raw:null};
    });
    jobs.requestStockRefresh(1);await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare('SELECT book_volume_id AS id,branch FROM branchbook ORDER BY book_volume_id').all()).toEqual([
      {id:1,branch:'NEW'},{id:5,branch:'SEOUL-5'}
    ]);
    expect(getStockRefreshProgress(1)).toMatchObject({success:1,empty:1,fail:2,status:'COMPLETED'});
    expect(refreshLogs.getStockRefreshLogs(1).items.map(item => item.volumeId)).toEqual([4,3]);
  });
  it('leaves the owner inventory empty on a complete upstream outage',async()=>{
    volume(1);volume(2,1,2);stock(1,1,1);stock(2,1,2,2);
    sqlite.exec('UPDATE book_volumes SET ispurchased=1 WHERE id=2');
    vi.mocked(lookupUsedStocks).mockResolvedValue({successful:false,stocks:[],errorMessage:'접속 실패'});
    jobs.requestStockRefresh(1);await jobs.processNextStockRefreshJob();
    expect(sqlite.prepare('SELECT book_volume_id AS id,price FROM branchbook').all()).toEqual([]);
  });
});

describe("worker monitoring and scheduling", () => {
  it("reports missing, live, stopped and stale heartbeats and only the owner's queued wait", async () => {
    const { getWorkerStatus, recordWorkerHeartbeat } = await import("@/features/inventory/worker-status");
    sqlite.exec("DELETE FROM worker_heartbeat");
    expect(getWorkerStatus(1)).toEqual({ online: false, lastSeen: null, waitingSeconds: null });
    recordWorkerHeartbeat(true);
    expect(getWorkerStatus(1)).toMatchObject({ online: true, lastSeen: expect.any(String) });
    volume(1);
    jobs.requestStockRefresh(1);
    sqlite.exec("UPDATE stock_refresh_job SET updated_at=datetime('now','-2 minutes')");
    expect(getWorkerStatus(1).waitingSeconds).toBeGreaterThanOrEqual(120);
    expect(getWorkerStatus(2).waitingSeconds).toBeNull();
    sqlite.exec("UPDATE worker_heartbeat SET seen_at=datetime('now','-46 seconds')");
    expect(getWorkerStatus(1).online).toBe(false);
    recordWorkerHeartbeat(false);
    expect(getWorkerStatus(1).online).toBe(false);
  });

  it("starts a queued cover ZIP and metadata enrichment between stock batches", async () => {
    const { createCoverArchive } = await import("@/features/backup/archive");
    const upload = await import("@/features/backup/upload");
    const { requestMetadataEnrichment } = await import("@/features/books/enrichment-job");
    const { processOtherJobs } = await import("@/worker/background-jobs");
    for (let id=1; id<=30; id++) volume(id, 1, id);
    // Measure at the worker's actual queue claims, on the same clock as the enqueue.
    sqlite.exec(`CREATE TEMP TABLE claims(kind TEXT, at REAL, processed INTEGER);
      CREATE TEMP TRIGGER cover_claim AFTER UPDATE OF status ON backup_upload_job
      WHEN NEW.status='PROCESSING' AND OLD.status='QUEUED' BEGIN
        INSERT INTO claims SELECT 'zip',unixepoch('subsec'),processed FROM stock_refresh_job; END;
      CREATE TEMP TRIGGER metadata_claim AFTER UPDATE OF status ON metadata_enrichment_job
      WHEN NEW.status='RUNNING' AND OLD.status='QUEUED' BEGIN
        INSERT INTO claims SELECT 'metadata',unixepoch('subsec'),processed FROM stock_refresh_job; END;`);
    try {
      for (const interleaved of [false, true]) {
        sqlite.exec("DELETE FROM claims");
        const chunks: Buffer[] = [];
        for await (const chunk of createCoverArchive(2)) chunks.push(Buffer.from(chunk));
        const bytes = new Uint8Array(Buffer.concat(chunks));
        const { uploadId } = upload.createCoverUpload(2, { filename: "fixture.zip", totalSize: bytes.length, totalChunks: 1 });
        await upload.saveCoverChunk(2, uploadId, 0, new Request("http://localhost", {method:"PUT", body:bytes}));
        // Owner 2 has one book with no volumes. Let enrichment finish without an external lookup.
        sqlite.exec("UPDATE books SET author=NULL,description=NULL WHERE owner_id=2");
        let queued = false;
        vi.mocked(lookupUsedStocks).mockImplementation(async () => {
          if (!queued) {
            queued = true;
            await upload.completeCoverUpload(2, uploadId);
            requestMetadataEnrichment(2);
            sqlite.exec("UPDATE books SET author='fixture',description='fixture' WHERE owner_id=2");
            sqlite.exec("INSERT INTO claims VALUES('queued',unixepoch('subsec'),0)");
          }
          await new Promise(resolve => setTimeout(resolve, 30));
          return { successful: true, raw: {}, stocks: [] };
        });
        jobs.requestStockRefresh(1);
        await jobs.processNextStockRefreshJob(interleaved ? async () => { await processOtherJobs(); } : undefined);
        await processOtherJobs();
        const rows = sqlite.prepare(`SELECT kind,processed,ROUND(1000*(at-(SELECT at FROM claims WHERE kind='queued'))) waitMs
          FROM claims WHERE kind<>'queued' ORDER BY at,kind DESC`).all() as Array<{kind:string;processed:number;waitMs:number}>;
        expect(rows.map(row => [row.kind,row.processed])).toEqual([["zip",interleaved?10:30],["metadata",interleaved?10:30]]);
        expect(upload.getCoverUploadStatus(2, uploadId).status).toBe("COMPLETED");
        expect(sqlite.prepare("SELECT status, failed FROM metadata_enrichment_job WHERE owner_id=2").get()).toEqual({ status:"COMPLETED", failed:0 });
        console.info(interleaved ? "10권마다" : "전체 완료 후", rows);
      }
    } finally { sqlite.exec("DROP TRIGGER cover_claim; DROP TRIGGER metadata_claim; DROP TABLE claims"); }
  });
});

it("allows only the owner to delete a terminal stock run while retaining pending failures and stock", async () => {
  volume(1); volume(2,1,2);
  jobs.requestStockRefresh(1);
  const runId = getStockRefreshProgress(1).runId!;
  expect(() => refreshLogs.deleteStockRun(2, runId)).toThrow("찾을 수 없습니다");
  expect(() => refreshLogs.deleteStockRun(1, runId)).toThrow("삭제할 수 없습니다");
  jobs.changeStockPause(1, runId, "pause");
  expect(() => refreshLogs.deleteStockRun(1, runId)).toThrow("삭제할 수 없습니다");
  jobs.changeStockPause(1, runId, "resume");
  vi.mocked(lookupUsedStocks).mockRejectedValue(new Error("fixture"));
  await jobs.processNextStockRefreshJob();
  stock(1,1,2);
  expect(refreshLogs.getStockRunDetail(1, runId).total).toBe(2);
  refreshLogs.deleteStockRun(1, runId);
  expect(() => refreshLogs.getStockRunDetail(1, runId)).toThrow("찾을 수 없습니다");
  expect(sqlite.prepare("SELECT COUNT(*) FROM stock_refresh_error WHERE run_id=?").pluck().get(runId)).toBe(0);
  expect(refreshLogs.getStockRefreshFailureCount(1)).toBe(2);
  expect(sqlite.prepare("SELECT COUNT(*) FROM branchbook").pluck().get()).toBe(1);
});
