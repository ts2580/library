import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";

vi.mock("server-only", () => ({}));
const api = vi.hoisted(() => vi.fn());
// Business-rule regressions use normalized provider fixtures. HTML parsing/transport
// contracts are exercised separately in aladin-html and aladin-client tests.
const stockLookup = vi.hoisted(() => vi.fn());
vi.mock("@/features/aladin/service", async original => {
  const actual = await original<typeof import("@/features/aladin/service")>();
  const { aladinSearchSchema } = await import("@/features/aladin/validation");
  const { decodeHTMLStrict } = await import("entities");
  return { ...actual, lookupUsedStocks: stockLookup, searchAladinBooks: async (input: unknown) => {
    const p = aladinSearchSchema.parse(input);
    const raw = await api("ItemSearch.aspx", { Query:p.query, QueryType:p.queryType, SearchTarget:p.searchTarget,
      Sort:p.sort, Cover:p.cover, MaxResults:p.maxResults, start:p.page, RecentPublishFilter:p.recentPublishFilter,
      CategoryId:p.categoryId, outofStockfilter:p.outOfStockFilter });
    return { page:raw.startIndex ?? p.page, pageSize:raw.itemsPerPage ?? p.maxResults,
      totalResults:raw.totalResults ?? raw.item?.length ?? 0, items:(raw.item ?? []).map((i: Record<string, unknown>) => ({
        title:"제목 없음", author:null, isbn13:null, isbn:null, cover:null, priceSales:null,
        link:null, pubDate:null, categoryName:null, ...i,
        description:typeof i.description === "string" ? decodeHTMLStrict(i.description) : null
      })) };
  }};
});
const remoteCover = vi.hoisted(() => vi.fn());
vi.mock("@/features/covers/service", async (original) => {
  const actual = await original<typeof import("@/features/covers/service")>();
  return { ...actual, persistCover: (input: Parameters<typeof actual.persistCover>[0]) =>
    input.remoteUrl && !input.file ? remoteCover(input) : actual.persistCover(input) };
});
const directory = mkdtempSync(path.join(tmpdir(), "bookshelf-parity-"));
process.env.BOOKSHELF_DB_PATH = path.join(directory, "bookshelf.sqlite");
process.env.BOOKSHELF_DATA_DIR = directory;
const { sqlite } = await import("@/db");
const { createBook, updateBook, updateVolume, addVolume, deleteVolumes } = await import("@/features/books/service");
const { enrichMissingBookInfo } = await import("@/features/books/enrichment");
const { getDashboardData } = await import("@/features/dashboard/queries");
const { searchOwnedVolumes } = await import("@/features/books/queries");
const { withOwnership } = await import("@/features/aladin/ownership");
const { importExcelBackup, exportExcelBackup } = await import("@/features/backup/excel");
const { regeneratePendingCovers } = await import("@/features/covers/regeneration");
const { lookupUsedStocks, searchAladinBooks } = await import("@/features/aladin/service");
const { importAladinSelection } = await import("@/features/aladin/bulk-import");
const { importAladinItem } = await import("@/features/aladin/import");
const { getBookDetail } = await import("@/features/books/queries");
const { processNextStockRefreshJob, requestStockRefresh } = await import("@/features/inventory/service");

beforeEach(() => {
  sqlite.exec("DELETE FROM branchbook; DELETE FROM book_volumes; DELETE FROM books; DELETE FROM member;");
  sqlite.exec("INSERT INTO member(id,username,password_hash) VALUES(1,'audit','test'),(2,'foreign','test'); INSERT INTO books(id,name,owner_id,cover_generated) VALUES(1,'시리즈',1,1),(2,'다른 계정',2,1);");
  sqlite.exec("UPDATE stock_refresh_job SET status='IDLE', requested_by=NULL, running=0");
  api.mockReset().mockResolvedValue({ item: [] });
  stockLookup.mockReset().mockResolvedValue({ successful:true,stocks:[],raw:null });
  remoteCover.mockReset().mockImplementation(async () => {
    mkdirSync(path.join(directory, "covers/1"), { recursive: true });
    writeFileSync(path.join(directory, "covers/1/rebuilt.webp"), "fixture");
    return "cover://1/rebuilt.webp";
  });
});
afterAll(() => { sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
const payload = { name: "수정한 권", seq: "2", isbn13: "", author: "", price: "", description: "", link: "", pubDate: "", coverUrl: "" };
function volume(id = 1, book = 1, seq: number | null = 1) {
  sqlite.prepare("INSERT INTO book_volumes(id,book,volume,name,cover_generated) VALUES(?,?,?,'권 제목',1)").run(id, book, seq);
}
async function workbookFile(workbook: ExcelJS.Workbook) {
  return new File([new Uint8Array(await workbook.xlsx.writeBuffer())], "backup.xlsx");
}

describe("Java feature parity regressions", () => {
  it("pages matching volumes within one book before joining stock and keeps full-book totals", () => {
    sqlite.exec("INSERT INTO books(id,name,owner_id) VALUES(3,'다른 시리즈',1)");
    for (let index = 1; index <= 22; index++) volume(index, 1, index);
    volume(23, 1, null);
    volume(24, 2, 1);
    volume(25, 3, 1);
    sqlite.exec(`
      UPDATE book_volumes SET name='특별 수록' WHERE id % 2 = 0 OR id=25;
      UPDATE book_volumes SET author='100%_!', isbn13='9780000000022' WHERE id=22;
      INSERT INTO branchbook(book,book_volume_id,volume,branch,price) VALUES
        (1,22,22,'A','2,000'),(1,22,22,'B','900');
    `);
    const first = getBookDetail(1, 1, { query: "특별" })!;
    expect(first.volumePage).toMatchObject({ page: 1, totalCount: 11, totalPages: 2 });
    expect(first.volumes.map(v => v.seq)).toEqual([2,4,6,8,10,12,14,16,18,20]);
    expect(first).toMatchObject({ volumeCount: 23, nextVolume: 23 });
    const last = getBookDetail(1, 1, { query: " 특별 ".normalize("NFD"), page: 99 })!;
    expect(last.volumePage.page).toBe(2);
    expect(last.volumes).toMatchObject([{ seq: 22, stockCount: 2, minStockPrice: 900 }]);
    expect(getBookDetail(1, 1, { page: 3 })!.volumes.map(v => v.seq)).toEqual([21, 22, null]);
    expect(getBookDetail(2, 1, { query: "특별" })).toBeNull();
    const ids = (query: string) => getBookDetail(1, 1, { query })!.volumes.map(v => v.id);
    expect(ids("2권")).toEqual([2]);
    expect(ids("2")).toEqual([2]);
    expect(ids("외전")).toEqual([23]);
    expect(ids("9780000000022")).toEqual([22]);
    expect(ids("%_!")).toEqual([22]);
    expect(ids("검색 결과 없음")).toEqual([]);
  });

  it("keeps explicit selection order for an existing book, including reselections and side stories", async () => {
    volume();
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 4, item: [1, 2, 3, 4].map(index => ({
      title: `선택 ${index}`, isbn13: `978000000010${index}`, pubDate: ["2026-07-31", "2026-05-29", "2026-05-29", "2026-03-20"][index - 1]
    })) });
    await importAladinSelection(1, { query: "검색", seriesName: "기존 책", targetBookId: 1, sideStory: false, preserveSelectionOrder: true,
      selection: [3, 2, 1].map(index => ({ page: 1, key: `978000000010${index}`, sideStory: index === 2 })) });
    expect(sqlite.prepare("SELECT name,volume FROM book_volumes WHERE book=1 AND isbn13 IS NOT NULL ORDER BY id").all()).toEqual([
      { name: "선택 3", volume: 2 }, { name: "선택 2", volume: null }, { name: "선택 1", volume: 3 }
    ]);
  });
  it("breaks equal publication dates by natural title order across pages", async () => {
    api.mockImplementation(async (_endpoint, params) => ({ startIndex: params.start, itemsPerPage: 20, totalResults: 40,
      item: [1, 2].map(index => ({ title: `검색 ${params.start}-${index}`, isbn13: `9780000000${params.start}0${index}`, pubDate: "2026-05-29" })) }));
    await importAladinSelection(1, { query: "검색", seriesName: "기존 책", targetBookId: 1, sideStory: false,
      selection: [2, 1].flatMap(page => [2, 1].map(index => ({ page, key: `9780000000${page}0${index}` }))) });
    expect(sqlite.prepare("SELECT name,volume FROM book_volumes WHERE book=1 ORDER BY volume").all()).toEqual([
      { name: "검색 1-1", volume: 1 }, { name: "검색 1-2", volume: 2 }, { name: "검색 2-1", volume: 3 }, { name: "검색 2-2", volume: 4 }
    ]);
  });
  it("assigns screenshot titles to matching volumes when search results are descending", async () => {
    volume(1, 1, 29);
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 4,
      item: [33, 32, 31, 30].map(number => ({ title: `츠구모모 ${number}`, isbn13: `9791167695${number}0`,
        pubDate: number === 30 ? "2026-09-29" : "2026-09-30" })) });
    await importAladinSelection(1, { query: "검색", seriesName: "기존 책", targetBookId: 1, sideStory: false,
      selection: [33, 32, 31, 30].map(number => ({ page: 1, key: `9791167695${number}0` })) });
    expect(sqlite.prepare("SELECT name,volume FROM book_volumes WHERE book=1 AND isbn13 IS NOT NULL ORDER BY volume").all()).toEqual(
      [30, 31, 32, 33].map(number => ({ name: `츠구모모 ${number}`, volume: number }))
    );
  });
  it.each([
    "&lt;책&gt; &amp; &quot;설명&quot; &#39;인용&#39; &#x1F4DA; &nbsp;",
    "<책> <img src=x onerror=alert(1)> &unknown;",
    "&amp;lt;책&amp;gt;",
    null
  ])("preserves stored book and volume descriptions verbatim: %s", (stored) => {
    volume();
    sqlite.prepare("UPDATE books SET description=? WHERE id=1").run(stored);
    sqlite.prepare("UPDATE book_volumes SET description=? WHERE id=1").run(stored);
    for (let read = 0; read < 2; read++) {
      const detail = getBookDetail(1, 1)!;
      expect(detail.description).toBe(stored);
      expect(detail.volumes[0]?.description).toBe(stored);
    }
  });
  it("preserves literal entities through manual edits, enrichment and repeated Excel restore", async () => {
    const description = "&lt;code&gt; AT&amp;T &amp;lt;literal&amp;gt;";
    const input = { name: "직접 입력 책", author: "", description, type: "", totalVolume: "", coverUrl: "" };
    const bookId = await createBook(1, input);
    await addVolume(1, bookId, { ...payload, description });
    api.mockResolvedValue({ item: [{ title: payload.name, author: "보강 저자", description: "다른 &lt;설명&gt;" }] });
    await enrichMissingBookInfo(1, bookId);
    for (let attempt = 0; attempt < 2; attempt++) {
      const detail = getBookDetail(1, bookId)!;
      expect(detail.description).toBe(description);
      expect(detail.volumes[0]?.description).toBe(description);
      await updateBook(1, bookId, { ...input, author: "변경 저자", description: detail.description });
      await updateVolume(1, bookId, detail.volumes[0]!.id, { ...payload, author: "변경 저자", description: detail.volumes[0]!.description });
    }
    const file = new File([new Uint8Array(await exportExcelBackup(1, "audit"))], "literal.xlsx");
    for (let attempt = 0; attempt < 2; attempt++) {
      await importExcelBackup(2, file);
      const restored = sqlite.prepare("SELECT id FROM books WHERE owner_id=2 AND name=?").get(input.name) as { id: number };
      const detail = getBookDetail(2, restored.id)!;
      expect(detail.description).toBe(description);
      expect(detail.volumes[0]?.description).toBe(description);
    }
    expect(sqlite.prepare("SELECT description FROM books WHERE id=?").get(bookId)).toEqual({ description });
    expect(sqlite.prepare("SELECT description FROM book_volumes WHERE book=?").get(bookId)).toEqual({ description });
  });
  it.each([
    ["&lt;책&gt; &amp; &quot;설명&quot; &#39;인용&#39; &#x1F4DA; &nbsp;끝", '<책> & "설명" \'인용\' 📚 \u00a0끝'],
    ["&amp;lt;code&amp;gt; AT&amp;amp;T", "&lt;code&gt; AT&amp;T"],
    ["<img src=x onerror=alert(1)> &unknown;", "<img src=x onerror=alert(1)> &unknown;"],
    [null, null]
  ])("decodes Aladin descriptions once before single and bulk registration: %s", async (description, expected) => {
    const response = { startIndex: 1, itemsPerPage: 20, totalResults: 1, item: [{ title: "알라딘 권", isbn13: "9780000000111", description }] };
    api.mockResolvedValue(response);
    const item = (await searchAladinBooks({ query: "검색" })).items[0]!;
    expect(item.description).toBe(expected);
    const single = await importAladinItem(1, { title: item.title, author: "", description: item.description ?? "", isbn13: item.isbn13,
      cover: "", price: "", link: "", pubDate: "", categoryName: "" });
    api.mockResolvedValue({ ...response, item: [{ ...response.item[0], isbn13: "9780000000222" }] });
    const bulk = await importAladinSelection(1, { query: "검색", seriesName: "일괄 등록", targetBookId: null, sideStory: false,
      selection: [{ page: 1, key: "9780000000222" }] });
    for (const { bookId } of [single, bulk]) {
      const detail = getBookDetail(1, bookId)!;
      const stored = expected;
      expect(detail.description).toBe(stored);
      expect(detail.volumes[0]?.description).toBe(stored);
      expect(sqlite.prepare("SELECT description FROM books WHERE id=?").get(bookId)).toEqual({ description: stored });
    }
  });
  it("keeps a manual description override while decoding selected Aladin volumes", async () => {
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 1,
      item: [{ title: "알라딘 권", isbn13: "9780000000111", description: "&amp;lt;code&amp;gt;" }] });
    const description = "직접 입력 &lt;code&gt; AT&amp;T";
    const { bookId } = await importAladinSelection(1, { query: "검색", seriesName: "수동 설명", targetBookId: null, sideStory: false,
      selection: [{ page: 1, key: "9780000000111" }] },
      { book: { name: "수동 설명", author: "", description, type: "", totalVolume: "", coverUrl: "" } });
    expect(getBookDetail(1, bookId)).toMatchObject({ description, volumes: [{ description: "&lt;code&gt;" }] });
  });
  it.each(["완결 12권", null])("preserves the total-volume memo %s across manual and Aladin changes", async (memo) => {
    sqlite.prepare("UPDATE books SET totalvolume=? WHERE id=1").run(memo);
    const manualId = await addVolume(1, 1, payload);
    expect(getBookDetail(1, 1)).toMatchObject({ totalVolume: memo, volumeCount: 1 });
    deleteVolumes(1, 1, [manualId]);
    expect(getBookDetail(1, 1)).toMatchObject({ totalVolume: memo, volumeCount: 0 });
    await importAladinItem(1, { targetBookId: 1, title: "개별 등록", author: "", description: "", isbn13: "9780000000111", cover: "", price: "", link: "", pubDate: "", categoryName: "" });
    expect(getBookDetail(1, 1)).toMatchObject({ totalVolume: memo, volumeCount: 1 });
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 1, item: [{ title: "선택 등록", isbn13: "9780000000222" }] });
    await importAladinSelection(1, { query: "검색", seriesName: "기존 시리즈", targetBookId: 1, sideStory: false, selection: [{ page: 1, key: "9780000000222" }] });
    expect(getBookDetail(1, 1)).toMatchObject({ totalVolume: memo, volumeCount: 2 });
    const backup = await exportExcelBackup(1, "audit");
    await importExcelBackup(1, new File([new Uint8Array(backup)], "memo.xlsx"));
    expect(getBookDetail(1, 1)).toMatchObject({ totalVolume: memo, volumeCount: 2 });
  });
  it("preserves independent seq and volume values including nulls through Excel export and repeated restore", async () => {
    const expected = [{ seq: 99, volume: 3 }, { seq: 7, volume: null }, { seq: null, volume: 4 }, { seq: null, volume: null }, { seq: 0, volume: 0 }];
    expected.forEach((row, index) => sqlite.prepare("INSERT INTO book_volumes(book,name,seq,volume) VALUES(1,?,?,?)").run(`권 ${index}`, row.seq, row.volume));
    const file = new File([new Uint8Array(await exportExcelBackup(1, "audit"))], "numbers.xlsx");
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await file.arrayBuffer());
    expect(workbook.getWorksheet("Volumes")!.getRow(1).values).toEqual(expect.arrayContaining(["seq", "volume"]));
    sqlite.exec("DELETE FROM book_volumes; DELETE FROM books WHERE owner_id=1");
    await importExcelBackup(1, file);
    await importExcelBackup(1, file);
    expect(sqlite.prepare("SELECT seq,volume FROM book_volumes ORDER BY id").all()).toEqual(expected);
  });
  it.each(["seq", "volume"])("continues to restore old Excel backups with only a %s column", async (column) => {
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books"); books.addRow(["source_id", "name"]); books.addRow(["A", "기존 형식"]);
    const volumes = workbook.addWorksheet("Volumes"); volumes.addRow(["book_source_id", "name", column]); volumes.addRow(["A", "3권", 3]); volumes.addRow(["A", "외전", null]);
    await importExcelBackup(1, await workbookFile(workbook));
    expect(sqlite.prepare("SELECT seq,volume FROM book_volumes ORDER BY id").all()).toEqual([{ seq: 3, volume: 3 }, { seq: null, volume: null }]);
  });
  it("restores single-item numbering, category and total-volume notes with server-resolved metadata", async () => {
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 1, item: [{ title: "서버 권 제목", isbn13: "9780000000101", isbn: "123456789X", author: "서버 저자" }] });
    const result = await importAladinSelection(1, { query: "검색", seriesName: "새 시리즈", targetBookId: null, sideStory: false, startVolume: 7, category: "직접 분류", totalVolume: "완결 12권", selection: [{ page: 1, key: "9780000000101" }] });
    expect(sqlite.prepare("SELECT name,type,totalvolume FROM books WHERE id=?").get(result.bookId)).toEqual({ name: "새 시리즈", type: "직접 분류", totalvolume: "완결 12권" });
    expect(sqlite.prepare("SELECT volume,name,author FROM book_volumes WHERE book=?").get(result.bookId)).toEqual({ volume: 7, name: "서버 권 제목", author: "서버 저자" });
    await expect(importAladinSelection(1, { query: "검색", seriesName: "타인 도서", targetBookId: 2, sideStory: true, selection: [{ page: 1, key: "9780000000101" }] })).rejects.toThrow();
  });
  it("recognizes an existing ISBN10 even when the search result now also includes ISBN13", async () => {
    volume(); sqlite.exec("UPDATE book_volumes SET isbn='123456789X'");
    const item = { title: "같은 권", isbn13: "9780000000101", isbn: "123456789X", cover: null, author: null, description: null, priceSales: null, link: null, pubDate: null, categoryName: null };
    expect((await withOwnership(1, { page: 1, pageSize: 20, totalResults: 1, items: [item] })).items[0]?.owned).toBe(true);
    api.mockResolvedValue({ totalResults: 1, item: [item] });
    await expect(importAladinSelection(1, { query: "검색", seriesName: "중복", targetBookId: null, sideStory: false, selection: [{ page: 1, key: item.isbn13 }] })).rejects.toThrow("이미 등록");
  });
  it("applies the category edited from a volume to its parent book and keeps owner isolation", async () => {
    volume(); await updateVolume(1, 1, 1, { ...payload, type: "변경한 분류" });
    expect(sqlite.prepare("SELECT type FROM books WHERE id=1").get()).toEqual({ type: "변경한 분류" });
    expect(sqlite.prepare("SELECT type FROM books WHERE id=2").get()).toEqual({ type: null });
    expect(getDashboardData(1).categories).toMatchObject([{ category: "변경한 분류", volumeCount: 1 }]);
  });
  it("includes purchased, planned and excluded volumes in category total amounts", () => {
    volume(); volume(2, 1, 2); volume(3, 1, 3); volume(4, 2, 1);
    sqlite.exec("UPDATE book_volumes SET price='1,000',ispurchased=1 WHERE id=1; UPDATE book_volumes SET price='2,000' WHERE id=2; UPDATE book_volumes SET price='3,000',noneedtobuy=1 WHERE id=3; UPDATE book_volumes SET price='99999' WHERE id=4");
    expect(getDashboardData(1).categories).toEqual([{ category: "미분류", volumeCount: 3, purchasedAmount: 1000, plannedAmount: 2000, totalAmount: 6000 }]);
  });
  it("searches ISBN10 and sorts imported volumes by registration date", () => {
    volume(); volume(2, 1, 2);
    sqlite.exec("UPDATE book_volumes SET isbn='123456789X',createddate='2026-10-01' WHERE id=1; UPDATE book_volumes SET createddate='2020-01-01' WHERE id=2");
    expect(searchOwnedVolumes(1, { query: "123456789X" }).items.map((item) => item.id)).toEqual([1]);
    expect(searchOwnedVolumes(1, { sort: "recent" }).items.map((item) => item.id)).toEqual([1, 2]);
  });

  it("separates volume title, author and ISBN searches without excluding ISBN-free volumes or leaking owners", () => {
    volume(); volume(2, 1, 2); volume(3, 2, 1);
    sqlite.exec("UPDATE books SET type='소설',author='시리즈 저자' WHERE id=1; UPDATE book_volumes SET name='독립 권 제목',author='권 저자' WHERE id IN (1,3); UPDATE book_volumes SET name='다른 제목',isbn='123456789X',isbn13='9780000000001' WHERE id=2");
    expect(searchOwnedVolumes(1, { field: "title", query: "독립 권" }).items.map(item => item.id)).toEqual([1]);
    expect(searchOwnedVolumes(1, { field: "author", query: "권 저자", type: "소설" }).items).toEqual([expect.objectContaining({ id: 1, isbn13: null, author: "권 저자" })]);
    expect(searchOwnedVolumes(1, { field: "author", query: "시리즈 저자" }).total).toBe(2);
    expect(searchOwnedVolumes(1, { field: "author", query: "독립 권" }).total).toBe(0);
    expect(searchOwnedVolumes(1, { field: "title", query: "9780000000001" }).total).toBe(0);
    for (const query of ["123456789X", "9780000000001"]) expect(searchOwnedVolumes(1, { field: "isbn", query }).items.map(item => item.id)).toEqual([2]);
    expect(searchOwnedVolumes(1, { field: "title", query: "독립 권", type: "만화" }).total).toBe(0);
    expect(searchOwnedVolumes(1, { field: "isbn", query: "" }).total).toBe(2);
  });

  it("paginates ISBN-free volume searches and treats wildcard characters literally", () => {
    for (let id = 1; id <= 23; id++) volume(id, 1, id);
    volume(24, 2, 1);
    sqlite.exec("UPDATE book_volumes SET name='제목 100%_!',author='권 저자'");
    const result = searchOwnedVolumes(1, { field: "title", query: "100%_!", page: 2 });
    expect(result).toMatchObject({ total: 23, totalPages: 2, page: 2 });
    expect(result.items).toHaveLength(3);
    expect(result.items.every(item => item.bookId === 1 && item.isbn13 == null)).toBe(true);
    expect(searchOwnedVolumes(1, { field: "author", query: "권 저자", page: 99 }).page).toBe(2);
  });

  it("preserves multiple identically named books and volumes through repeated Excel restores", async () => {
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books"); books.addRow(["source_id", "name"]); books.addRow(["A", "같은 책"]); books.addRow(["B", "같은 책"]);
    const volumes = workbook.addWorksheet("Volumes"); volumes.addRow(["source_id", "book_source_id", "name", "volume"]);
    volumes.addRow(["1", "A", "같은 권", 1]); volumes.addRow(["2", "A", "같은 권", 1]); volumes.addRow(["3", "B", "같은 권", 1]);
    const file = await workbookFile(workbook);
    await importExcelBackup(1, file);
    expect(await importExcelBackup(1, file)).toMatchObject({ booksCreated: 0, booksUpdated: 2, volumesCreated: 0, volumesUpdated: 3 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM book_volumes").get()).toEqual({ n: 3 });
  });
  it("rolls back Excel imports that ambiguously merge separate ISBN series", async () => {
    volume(); sqlite.exec("INSERT INTO books(id,name,owner_id) VALUES(3,'다른 시리즈',1)"); volume(2, 3, 1);
    sqlite.exec("UPDATE book_volumes SET isbn13='9780000000001' WHERE id=1; UPDATE book_volumes SET isbn13='9780000000002' WHERE id=2");
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books"); books.addRow(["source_id", "name"]); books.addRow(["A", "합쳐진 책"]);
    const volumes = workbook.addWorksheet("Volumes"); volumes.addRow(["book_source_id", "name", "isbn13"]);
    volumes.addRow(["A", "권 하나", "9780000000001"]); volumes.addRow(["A", "권 둘", "9780000000002"]);
    await expect(importExcelBackup(1, await workbookFile(workbook))).rejects.toThrow("여러 기존 도서");
    expect(sqlite.prepare("SELECT name FROM books WHERE owner_id=1 ORDER BY id").all()).toEqual([{ name: "시리즈" }, { name: "다른 시리즈" }]);
  });
  it("uses the same advanced Aladin filters when revalidating a selected page", async () => {
    api.mockResolvedValue({ startIndex: 2, itemsPerPage: 10, totalResults: 30, item: [{ title: "필터 도서", isbn13: "9780000000001" }] });
    const result = await importAladinSelection(1, { query: "작가", seriesName: "작가 검색 결과", targetBookId: null, sideStory: false,
      searchOptions: { queryType: "Author", searchTarget: "Foreign", sort: "SalesPoint", cover: "None", maxResults: 10, recentPublishFilter: 3, categoryId: 123, outOfStockFilter: true },
      selection: [{ page: 2, key: "9780000000001" }] });
    expect(result.count).toBe(1);
    expect(api).toHaveBeenCalledWith("ItemSearch.aspx", expect.objectContaining({ Query: "작가", QueryType: "Author", SearchTarget: "Foreign", Sort: "SalesPoint", Cover: "None", MaxResults: 10, start: 2, RecentPublishFilter: 3, CategoryId: 123, outofStockfilter: true }));
  });
  it("deletes only selected owned volumes and rejects a mixed-owner batch atomically", () => {
    volume(1); volume(2, 1, 2); volume(3, 2, 1);
    sqlite.exec("INSERT INTO branchbook(id,book,book_volume_id,volume,branch) VALUES(1,1,1,1,'SEOUL'),(3,2,3,1,'SEOUL')");
    expect(() => deleteVolumes(1, 1, [1, 3])).toThrow();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM book_volumes").get()).toEqual({ n: 3 });
    expect(deleteVolumes(1, 1, [1, 2])).toBe(2);
    expect(sqlite.prepare("SELECT id FROM book_volumes").all()).toEqual([{ id: 3 }]);
    expect(sqlite.prepare("SELECT id FROM branchbook").all()).toEqual([{ id: 3 }]);
  });
  it.each([1, null])("removes ambiguous legacy stock only after every matching volume is selected: %s", (number) => {
    volume(1, 1, number); volume(2, 1, number); volume(3, 1, number); volume(4, 2, number);
    sqlite.prepare("INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,?,'SEOUL'),(2,2,?,'SEOUL')").run(number, number);
    deleteVolumes(1, 1, [1]);
    expect(sqlite.prepare("SELECT id FROM branchbook ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
    deleteVolumes(1, 1, [2, 3]);
    expect(sqlite.prepare("SELECT id FROM branchbook ORDER BY id").all()).toEqual([{ id: 2 }]);
  });
  it.each(["isbn13", "isbn10"])("rejects cross-book %s collisions inside a workbook before inserting data", async (column) => {
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books"); books.addRow(["source_id", "name"]); books.addRow(["A", "새 책 A"]); books.addRow(["B", "새 책 B"]);
    const volumes = workbook.addWorksheet("Volumes"); volumes.addRow(["book_source_id", "name", column]);
    volumes.addRow(["A", "첫 권", "9780000000001"]); volumes.addRow(["B", "다른 책의 권", "9780000000001"]);
    const file = await workbookFile(workbook);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(importExcelBackup(1, file)).rejects.toThrow("여러 도서");
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM books").get()).toEqual({ n: 2 });
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM book_volumes").get()).toEqual({ n: 0 });
    }
  });
  it("keeps valid ISBN workbook imports repeatable", async () => {
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books"); books.addRow(["source_id", "name"]); books.addRow(["A", "ISBN 책 A"]); books.addRow(["B", "ISBN 책 B"]);
    const volumes = workbook.addWorksheet("Volumes"); volumes.addRow(["book_source_id", "name", "isbn13"]);
    volumes.addRow(["A", "첫 권", "9780000000001"]); volumes.addRow(["B", "다른 권", "9780000000002"]);
    const file = await workbookFile(workbook);
    await importExcelBackup(1, file);
    expect(await importExcelBackup(1, file)).toMatchObject({ booksCreated: 0, booksUpdated: 2, volumesCreated: 0, volumesUpdated: 2 });
  });
  it("enriches missing metadata without overwriting an existing author or purchase state", async () => {
    volume(); sqlite.exec("UPDATE books SET author='직접 입력 저자' WHERE id=1; UPDATE book_volumes SET ispurchased=1,originalUrl='https://example.com/cover.jpg'");
    const description = "조회한 &lt;설명&gt; &amp; &#34;인용&#34;";
    const decoded = '조회한 <설명> & "인용"';
    api.mockResolvedValue({ totalResults: 1, item: [{ title: "권 제목", author: "알라딘 저자", description }] });
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 1, volumesUpdated: 1 });
    expect(sqlite.prepare("SELECT author,description FROM books WHERE id=1").get()).toEqual({ author: "직접 입력 저자", description: decoded });
    expect(sqlite.prepare("SELECT author,description,ispurchased,originalUrl FROM book_volumes").get()).toEqual({ author: "알라딘 저자", description: decoded, ispurchased: 1, originalUrl: "https://example.com/cover.jpg" });
    expect(getBookDetail(1, 1)?.description).toBe('조회한 <설명> & "인용"');
    expect(getBookDetail(1, 1)?.volumes[0]?.description).toBe('조회한 <설명> & "인용"');
    api.mockClear(); await expect(enrichMissingBookInfo(1, 2)).rejects.toThrow(); expect(api).not.toHaveBeenCalled();
  });
  it("enriches foreign books through an all-target ISBN search", async () => {
    volume();
    sqlite.exec("UPDATE books SET author='직접 입력 저자',description='기존 설명' WHERE id=1; UPDATE book_volumes SET isbn13='9780590353403',description='기존 권 설명'");
    api.mockImplementation(async (_endpoint, params) => ({ item: params.SearchTarget === "All" && params.Query === "9780590353403"
      ? [{ title: "Foreign edition", isbn13: "9780590353403", author: "J.K. Rowling", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=226560" }] : [] }));
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 0, volumesUpdated: 1 });
    expect(sqlite.prepare("SELECT author,description FROM book_volumes WHERE id=1").get()).toEqual({ author: "J.K. Rowling", description: "기존 권 설명" });
    expect(sqlite.prepare("SELECT author FROM books WHERE id=1").get()).toEqual({ author: "직접 입력 저자" });
  });
  it.each([null, "", "   ", "\t", "\r\n", "\u00a0", "\u3000", " \t\r\n\u00a0\u3000\ufeff"])("enriches a missing purchase link %s when author and description are already complete", async (link) => {
    volume(); volume(2, 1, 2); volume(3, 2, 1);
    sqlite.exec("UPDATE books SET author='직접 저자',description='직접 &lt;설명&gt;'; UPDATE book_volumes SET author='권 저자',description='권 &amp; 설명',ispurchased=1");
    sqlite.prepare("UPDATE book_volumes SET link=? WHERE id=1").run(link);
    sqlite.exec("UPDATE book_volumes SET link='https://example.com/existing' WHERE id=2");
    api.mockResolvedValue({ item: [{ title: "권 제목", author: "새 저자", description: "새 설명", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=123" }] });
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 0, volumesUpdated: 1 });
    expect(sqlite.prepare("SELECT author,description,link,ispurchased FROM book_volumes WHERE id=1").get()).toEqual({
      author: "권 저자", description: "권 &amp; 설명", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=123", ispurchased: 1
    });
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=2").get()).toEqual({ link: "https://example.com/existing" });
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=3").get()).toEqual({ link: null });
    api.mockClear();
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 0, volumesUpdated: 0 });
    expect(api).not.toHaveBeenCalled();
  });
  it("fills purchase links together with metadata and preserves links entered during the lookup", async () => {
    volume(); volume(2, 1, 2);
    api.mockImplementation(async () => {
      sqlite.exec("UPDATE book_volumes SET link='https://example.com/entered-during-search' WHERE id=2");
      return { item: [{ title: "권 제목", author: "보강 저자", description: "보강 설명", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=123" }] };
    });
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 1, volumesUpdated: 2 });
    expect(sqlite.prepare("SELECT author,description,link FROM book_volumes WHERE id=1").get()).toEqual({
      author: "보강 저자", description: "보강 설명", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=123"
    });
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=2").get()).toEqual({ link: "https://example.com/entered-during-search" });
  });
  it.each([null, "", "javascript:alert(1)", "https://user:password@example.com/book"])("ignores unusable purchase links from Aladin: %s", async (link) => {
    volume();
    sqlite.exec("UPDATE books SET author='저자',description='설명'; UPDATE book_volumes SET author='저자',description='설명'");
    api.mockResolvedValue({ item: [{ title: "권 제목", link }] });
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 0, volumesUpdated: 0 });
    expect(api).toHaveBeenCalled();
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=1").get()).toEqual({ link: null });
  });
  it.each(["isbn13", "isbn"])("uses an exact %s lookup before a same-title edition for purchase links", async (column) => {
    volume();
    const isbn = column === "isbn13" ? "9781234567890" : "123456789X";
    sqlite.exec("UPDATE books SET author='저자',description='설명'; UPDATE book_volumes SET author='저자',description='설명'");
    sqlite.prepare(`UPDATE book_volumes SET ${column}=? WHERE id=1`).run(isbn);
    api.mockImplementation(async (_endpoint, params) => ({ item: [params.Query === isbn && params.QueryType === "Keyword"
      ? { title: "다른 표기의 정확한 판본", [column]: isbn, link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=correct" }
      : { title: "권 제목", isbn13: "9789999999999", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=wrong" }] }));
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ volumesUpdated: 1 });
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=1").get()).toEqual({ link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=correct" });
    expect(api).toHaveBeenCalledWith("ItemSearch.aspx", expect.objectContaining({ Query: isbn, QueryType: "Keyword" }));
  });
  it("leaves a purchase link blank when a same-title result has a different ISBN", async () => {
    volume();
    sqlite.exec("UPDATE books SET author='저자',description='설명'; UPDATE book_volumes SET author='저자',description='설명',isbn13='9781234567890'");
    api.mockResolvedValue({ item: [{ title: "권 제목", isbn13: "9789999999999", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=wrong" }] });
    expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ volumesUpdated: 0 });
    expect(api).toHaveBeenCalled();
    expect(sqlite.prepare("SELECT link FROM book_volumes WHERE id=1").get()).toEqual({ link: null });
  });
  it.each([
    ["isbn13", "9781234567890", "9789999999999"],
    ["isbn", "123456789X", "9999999999"],
    ["isbn13", null, "9789999999999"]
  ] as const)("rechecks the current %s before saving a purchase link after an in-flight edit", async (column, initial, edited) => {
    volume();
    sqlite.exec("UPDATE books SET author='저자',description='설명'; UPDATE book_volumes SET author='저자',description='설명'");
    sqlite.prepare(`UPDATE book_volumes SET ${column}=? WHERE id=1`).run(initial);
    let complete!: (value: unknown) => void;
    api.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const pending = enrichMissingBookInfo(1, 1);
    expect(api).toHaveBeenCalledTimes(1);
    sqlite.prepare(`UPDATE book_volumes SET ${column}=? WHERE id=1`).run(edited);
    complete({ item: [{ title: "권 제목", [column]: initial ?? "9781234567890", link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=stale" }] });
    expect(await pending).toMatchObject({ booksUpdated: 0, volumesUpdated: 0 });
    expect(sqlite.prepare(`SELECT ${column},link FROM book_volumes WHERE id=1`).get()).toEqual({ [column]: edited, link: null });
  });
  it.each([
    ["isbn13", "978-1-234-56789-0", "9781234567890", "9781234567890"],
    ["isbn", "1-234-56789-x", "123456789X", "123456789X"],
    ["isbn13", "9781234567890", "978 1 234 56789 0", "9781234567890"],
    ["isbn", "123456789X", "1-234-56789-x", "123456789X"]
  ])("normalizes stored and response ISBNs for %s: %s / %s", async (column, stored, response, canonical) => {
    volume();
    sqlite.exec("UPDATE books SET author='저자',description='설명'; UPDATE book_volumes SET author='저자',description='설명'");
    sqlite.prepare(`UPDATE book_volumes SET ${column}=? WHERE id=1`).run(stored);
    const item = { title: "권 제목", [column]: response, link: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=normalized" };
    for (const keywordOnly of [false, true]) {
      sqlite.exec("UPDATE book_volumes SET link=NULL WHERE id=1");
      api.mockClear().mockImplementation(async (_endpoint, params) => ({ item: !keywordOnly || (params.Query === canonical && params.QueryType === "Keyword")
        ? [item] : [{ title: "권 제목", isbn13: "9789999999999", link: "https://example.com/wrong-edition" }] }));
      expect(await enrichMissingBookInfo(1, 1)).toMatchObject({ booksUpdated: 0, volumesUpdated: 1 });
      expect(sqlite.prepare(`SELECT ${column},link FROM book_volumes WHERE id=1`).get()).toEqual({ [column]: stored, link: item.link });
      if (keywordOnly) expect(api).toHaveBeenCalledWith("ItemSearch.aspx", expect.objectContaining({ Query: canonical, QueryType: "Keyword" }));
    }
  });
  it("imports the real Java Korean sheets, keys, ISBN10, side stories, and metadata", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("안내").addRow(["형식", "bookshelf-excel-backup"]);
    const books = book.addWorksheet("도서");
    books.addRow(["도서키", "제목", "저자", "분류", "총권수", "설명", "표지", "등록일"]);
    books.addRow(["B7", "이전 도서", "저자", "소설", "완결 10권", "설명", "", "2020-01-01"]);
    const volumes = book.addWorksheet("권");
    volumes.addRow(["도서키", "권키", "권번호", "외전", "ISBN13", "ISBN10", "제목", "저자", "분류", "가격", "구매완료", "구매불필요", "설명", "표지", "원본URL", "상품링크", "출간일", "등록일"]);
    volumes.addRow(["B7", "V1", 3, "아니오", "9780000000001", "123456789X", "정규 권", "저자", "소설", "1,000", "예", "아니오", "내용", "", "https://example.com/cover.jpg", "https://example.com/book", "2020-01-01", "2020-01-02"]);
    volumes.addRow(["B7", "V2", "", "예", "", "1234567881", "외전", "", "", "", "아니오", "예"]);
    const result = await importExcelBackup(1, await workbookFile(book));
    expect(result).toMatchObject({ booksCreated: 1, volumesCreated: 2 });
    expect(sqlite.prepare("SELECT type,totalvolume FROM books WHERE name='이전 도서'").get()).toEqual({ type: "소설", totalvolume: "완결 10권" });
    expect(sqlite.prepare("SELECT volume,isbn,ispurchased,originalUrl,link FROM book_volumes WHERE name='정규 권'").get()).toEqual({ volume: 3, isbn: "123456789X", ispurchased: 1, originalUrl: "https://example.com/cover.jpg", link: "https://example.com/book" });
    expect(sqlite.prepare("SELECT volume,noneedtobuy FROM book_volumes WHERE name='외전'").get()).toEqual({ volume: null, noneedtobuy: 1 });
  });
  it("rejects unrelated workbooks instead of reporting a successful empty import", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("random").addRow(["test"]); book.addWorksheet("other").addRow(["test"]);
    await expect(importExcelBackup(1, await workbookFile(book))).rejects.toThrow();
  });
  it("merges a renamed Excel book by ISBN and retains its stock without creating an empty duplicate", async () => {
    volume(); sqlite.exec("UPDATE book_volumes SET isbn13='9780000000001'; INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,1,'SEOUL')");
    const workbook = new ExcelJS.Workbook();
    const books = workbook.addWorksheet("Books");
    books.addRow(["source_id", "name"]); books.addRow(["B1", "새 이름"]);
    const volumes = workbook.addWorksheet("Volumes");
    volumes.addRow(["book_source_id", "name", "volume", "isbn13"]); volumes.addRow(["B1", "권 제목", 3, "9780000000001"]);
    await importExcelBackup(1, await workbookFile(workbook));
    const moved = sqlite.prepare("SELECT book,volume FROM book_volumes WHERE id=1").get() as { book: number; volume: number };
    expect(moved.book).toBe(1);
    expect(sqlite.prepare("SELECT id,name FROM books WHERE owner_id=1").all()).toEqual([{ id: 1, name: "새 이름" }]);
    expect(sqlite.prepare("SELECT book,volume,book_volume_id FROM branchbook").get()).toEqual({ ...moved, book_volume_id: 1 });
  });
  it("preserves the original cover URL when only purchase status is edited", async () => {
    volume(); sqlite.exec("UPDATE book_volumes SET originalUrl='https://example.com/original.jpg'");
    await updateVolume(1, 1, 1, { ...payload, isPurchased: "on" });
    expect(sqlite.prepare("SELECT originalUrl,ispurchased FROM book_volumes").get()).toEqual({ originalUrl: "https://example.com/original.jpg", ispurchased: 1 });
  });
  it("does not reassign ambiguous legacy stocks when one duplicate volume number changes", async () => {
    volume(); volume(2);
    sqlite.exec("INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,1,'SEOUL')");
    await updateVolume(1, 1, 1, payload);
    expect(sqlite.prepare("SELECT volume,book_volume_id FROM branchbook").get()).toEqual({ volume: 1, book_volume_id: null });
  });
  it.each([null, 0, 1])("invalidates uniquely resolved legacy stock for previous volume %s on ISBN change", async number => {
    volume(1, 1, number);
    sqlite.exec("UPDATE book_volumes SET isbn13='9780000000001'");
    sqlite.prepare("INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,?,'SEOUL')").run(number);
    await updateVolume(1, 1, 1, { ...payload, isbn13: "9780000000002" });
    expect(sqlite.prepare("SELECT * FROM branchbook").all()).toEqual([]);
  });
  it("renumbers a unique NULL legacy stock without conflating a zero volume", async () => {
    volume(1, 1, null); volume(2, 1, 0);
    sqlite.exec("INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,NULL,'SEOUL'),(2,1,0,'BUSAN')");
    await updateVolume(1, 1, 1, payload);
    expect(sqlite.prepare("SELECT volume,book_volume_id FROM branchbook ORDER BY id").all()).toEqual([
      { volume: 2, book_volume_id: 1 }, { volume: 0, book_volume_id: null }
    ]);
  });
  it("does not guess the link of ambiguous NULL legacy stock", async () => {
    volume(1, 1, null); volume(2, 1, null);
    sqlite.exec("INSERT INTO branchbook(id,book,volume,branch) VALUES(1,1,NULL,'SEOUL')");
    await updateVolume(1, 1, 1, payload);
    expect(sqlite.prepare("SELECT volume,book_volume_id FROM branchbook").get()).toEqual({ volume: null, book_volume_id: null });
  });
  it("restores missing generated covers using the retained original URL before Aladin", async () => {
    volume(); volume(2, 2);
    sqlite.exec("UPDATE book_volumes SET cover='cover://1/missing.webp', originalUrl='https://example.com/original.jpg' WHERE id=1");
    const result = await regeneratePendingCovers(1);
    expect(result).toMatchObject({ pendingVolumes: 1, generatedVolumes: 1 });
    expect(remoteCover).toHaveBeenCalledWith(expect.objectContaining({ remoteUrl: "https://example.com/original.jpg" }));
    expect(api).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT cover FROM book_volumes WHERE id=2").get()).toEqual({ cover: null });
  });
  it("uses the first uploaded volume cover for a book without a cover", async () => {
    await addVolume(1, 1, { ...payload, coverUrl: "https://example.com/cover.jpg" });
    expect(sqlite.prepare("SELECT cover,cover_generated FROM books WHERE id=1").get()).toEqual({ cover: "cover://1/rebuilt.webp", cover_generated: 1 });
  });
  it("retains ISBN10 and legacy cover references through an XLSX round trip", async () => {
    volume(); sqlite.exec("UPDATE book_volumes SET isbn='123456789X',cover='/covers/legacy.jpg'");
    const output = await exportExcelBackup(1, "audit");
    await importExcelBackup(1, new File([new Uint8Array(output)], "roundtrip.xlsx"));
    expect(sqlite.prepare("SELECT isbn,cover FROM book_volumes").get()).toEqual({ isbn: "123456789X", cover: "/covers/legacy.jpg" });
  });


  it("keeps Aladin registration available when a remote cover fails", async () => {
    api.mockResolvedValue({ startIndex: 1, itemsPerPage: 20, totalResults: 1, item: [{ title: "등록할 권", isbn13: "9780000000001", cover: "https://example.com/broken.jpg", categoryName: "국내도서>만화>판타지" }] });
    remoteCover.mockRejectedValue(new Error("image download failed"));
    const result = await importAladinSelection(1, { query: "등록할 권", seriesName: "새 시리즈", targetBookId: null, sideStory: false, selection: [{ page: 1, key: "9780000000001" }] });
    expect(result.count).toBe(1);
    expect(sqlite.prepare("SELECT originalUrl,cover_generated FROM book_volumes WHERE book=?").get(result.bookId)).toEqual({ originalUrl: "https://example.com/broken.jpg", cover_generated: 0 });
    expect(sqlite.prepare("SELECT type FROM books WHERE id=?").get(result.bookId)).toEqual({ type: "판타지" });
  });
  it("does not save stale stock when a volume is purchased during the lookup", async () => {
    volume(); sqlite.exec("UPDATE book_volumes SET isbn13='9780000000001'");
    stockLookup.mockImplementation(async () => {
      sqlite.exec("UPDATE book_volumes SET ispurchased=1 WHERE id=1");
      return { successful:true, stocks:[{branch:"SEOUL",branchName:"서울",price:"1000",grade:"상",bookLink:null,purchaseLink:null,title:"재고"}],raw:null };
    });
    requestStockRefresh(1); await processNextStockRefreshJob();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM branchbook").get()).toEqual({ n: 0 });
  });
});
