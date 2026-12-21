import "server-only";
import { inventoryCardsSql, stockPriceOrder } from "@/db/inventory";
import { sqlite } from "@/db";
import type { BranchInventoryItem, BranchStockItem, StockOffer, StockRefreshProgress } from "@/features/inventory/types";
import { escapeLike } from "@/lib/strings";
import { getStockRefreshFailureCount } from "@/features/inventory/refresh-log";

const inventoryVolume = "CASE WHEN bv.id IS NULL THEN bb.volume ELSE bv.volume END";
const inventoryOrder = `normalize_nfc(COALESCE(NULLIF(TRIM(b.name),''),NULLIF(TRIM(bv.name),''),bb.name,'')) COLLATE NOCASE,
  b.id, (${inventoryVolume}) IS NULL, ${inventoryVolume},
  normalize_nfc(COALESCE(NULLIF(TRIM(bv.name),''),bb.name,'')) COLLATE NOCASE, bb.id`;

export function searchInventory(ownerId: number, input: { query?: string; branch?: string; page?: number }) {
  const query = input.query?.normalize("NFC").trim().slice(0, 200) ?? "";
  const where: string[] = [];
  const args: Array<string | number> = [ownerId];
  if (input.branch) { where.push("COALESCE(NULLIF(TRIM(bb.branch), ''), 'UNKNOWN') = ?"); args.push(input.branch); }
  if (query) {
    where.push(`(normalize_nfc(COALESCE(bv.name, bb.name, b.name)) LIKE ? ESCAPE '!'
      OR normalize_nfc(bb.name) LIKE ? ESCAPE '!' OR normalize_nfc(b.name) LIKE ? ESCAPE '!' OR bv.isbn13 LIKE ? ESCAPE '!' OR bv.isbn LIKE ? ESCAPE '!'
      OR normalize_nfc(bb.branchname) LIKE ? ESCAPE '!' OR normalize_nfc(bb.branch) LIKE ? ESCAPE '!')`);
    args.push(...Array<string>(7).fill(`%${escapeLike(query)}%`));
  }
  const from = `FROM (${inventoryCardsSql(true)}) bb JOIN books b ON b.id = bb.book
    LEFT JOIN book_volumes bv ON bv.book = bb.book AND (
      bv.id = bb.book_volume_id OR (bb.book_volume_id IS NULL AND bv.id = (
        SELECT MIN(candidate.id) FROM book_volumes candidate
        WHERE candidate.book = bb.book AND candidate.volume = bb.volume HAVING COUNT(*) = 1
      ))
    ) ${where.length ? "WHERE " + where.join(" AND ") : ""}`;
  return sqlite.transaction(() => {
    const total = (sqlite.prepare(`SELECT COUNT(*) AS count ${from}`).get(...args) as { count: number }).count;
    const totalPages = Math.max(1, Math.ceil(total / 24));
    const page = Math.min(totalPages, Math.max(1, Math.floor(input.page || 1)));
    const items = sqlite.prepare(`SELECT bb.id, bb.branch, bb.book_volume_id AS volumeId, ${inventoryVolume} AS volumeNumber,
      COALESCE(NULLIF(TRIM(bb.branchname), ''), bb.branch) AS branchName,
      b.id AS bookId, b.name AS bookName, COALESCE(bv.name, bb.name) AS volumeName,
      bb.grade, COALESCE(NULLIF(bv.isbn13,''),bv.isbn) AS isbn13, bv.cover, bv.out_of_print AS outOfPrint, bv.sold_out AS soldOut, bb.price, bb.systemmodstamp AS checkedAt,
      (SELECT l.status FROM stock_refresh_log l WHERE l.volume_id=bv.id AND l.owner_id=b.owner_id ORDER BY l.id DESC LIMIT 1) AS lastLookupStatus, bb.booklink AS bookLink, bb.purchaseurl AS purchaseUrl
      ${from} ORDER BY ${inventoryOrder} LIMIT 24 OFFSET ?`).all(...args, (page - 1) * 24) as (BranchStockItem & { volumeId: number | null; volumeNumber: number | null })[];
    const offers = sqlite.prepare(`SELECT id, branch, grade, price, booklink AS bookLink, purchaseurl AS purchaseUrl
      FROM branchbook WHERE book=? AND book_volume_id=? AND COALESCE(TRIM(branch),'')=COALESCE(TRIM(?),'')
      ORDER BY ${stockPriceOrder}`);
    const cards = items.map(item => {
      const choices = item.volumeId === null ? [item]
        : offers.all(item.bookId, item.volumeId, item.branch) as StockOffer[];
      return { ...item, offers: choices };
    });
    return { items: cards, total, page, totalPages, query };
  })();
}

export function getStockRefreshProgress(ownerId: number): StockRefreshProgress {
  const completion = sqlite.prepare("SELECT run_id AS id FROM stock_refresh_completion WHERE owner_id=?")
    .get(ownerId) as { id: string } | undefined;
  const completionId = completion?.id ?? null;
  const pendingFailures = getStockRefreshFailureCount(ownerId);
  const row = sqlite.prepare(`
    SELECT running, completed, failed, total, processed, success, empty, fail, percent,
           COALESCE(message, '') AS message, updated_at AS updatedAt, status,
           requested_by AS requestedBy, mode, scope_book_id AS scopeBookId, run_id AS runId
    FROM stock_refresh_job
    WHERE id = 1
  `).get() as Record<string, unknown> | undefined;
  if (!row) {
    return { completionId, pendingFailures, mode: "REPLACE_ALL", scopeBookId: null, running: false, completed: false, failed: false, total: 0, processed: 0, success: 0, empty: 0, fail: 0, percent: 0, message: "아직 실행한 작업이 없습니다.", updatedAt: null, status: "IDLE" };
  }
  const status = row.status as StockRefreshProgress["status"];
  const requestedBy = row.requestedBy == null ? null : Number(row.requestedBy);
  if (requestedBy != null && requestedBy !== ownerId) {
    if (status === "QUEUED" || status === "RUNNING" || status === "PAUSED") {
      return {
        completionId,
        pendingFailures,
        mode: "REPLACE_ALL", scopeBookId: null,
        running: status !== "PAUSED", completed: false, failed: false, total: 0, processed: 0, success: 0,
        empty: 0, fail: 0, percent: 0,
        message: status === "PAUSED" ? "다른 계정의 재고 검색이 일시중지되었습니다." : "다른 계정의 재고 갱신 작업이 진행 중입니다.",
        updatedAt: row.updatedAt ? String(row.updatedAt) : null, status
      };
    }
    return { completionId, pendingFailures, mode: "REPLACE_ALL", scopeBookId: null, running: false, completed: false, failed: false, total: 0, processed: 0, success: 0, empty: 0, fail: 0, percent: 0, message: "아직 실행한 작업이 없습니다.", updatedAt: null, status: "IDLE" };
  }
  return {
    completionId,
    pendingFailures,
    runId: row.runId == null ? null : String(row.runId),
    mode: row.mode === "APPEND_BOOK" ? "APPEND_BOOK" : row.mode === "REFRESH_SELECTED" ? "REFRESH_SELECTED" : "REPLACE_ALL", scopeBookId: row.scopeBookId == null ? null : Number(row.scopeBookId),
    running: Boolean(row.running), completed: Boolean(row.completed), failed: Boolean(row.failed),
    total: Number(row.total), processed: Number(row.processed), success: Number(row.success),
    empty: Number(row.empty), fail: Number(row.fail), percent: Number(row.percent),
    message: String(row.message), updatedAt: row.updatedAt ? String(row.updatedAt) : null, status
  };
}

export function getBranchInventory(ownerId: number): BranchInventoryItem[] {
  return sqlite.prepare(`
    SELECT
      COALESCE(NULLIF(TRIM(bb.branch), ''), 'UNKNOWN') AS branch,
      MAX(COALESCE(NULLIF(NULLIF(TRIM(bb.branchname), ''), 'branchname'), NULLIF(TRIM(bb.branch), ''), '지점')) AS branchName,
      COUNT(*) AS stockCount,
      SUM(CASE WHEN REPLACE(COALESCE(bb.price, ''), ',', '') <> '' AND REPLACE(bb.price, ',', '') NOT GLOB '*[^0-9]*' THEN 1 ELSE 0 END) AS pricedCount,
      SUM(CASE WHEN REPLACE(COALESCE(bb.price, ''), ',', '') <> '' AND REPLACE(bb.price, ',', '') NOT GLOB '*[^0-9]*' THEN CAST(REPLACE(bb.price, ',', '') AS INTEGER) ELSE 0 END) AS totalAmount
    FROM (${inventoryCardsSql(true)}) bb
    GROUP BY 1
    ORDER BY totalAmount DESC, stockCount DESC, branchName ASC
  `).all(ownerId).map((row) => {
    const item = row as Record<string, unknown>;
    return {
      branch: String(item.branch), branchName: String(item.branchName),
      stockCount: Number(item.stockCount), pricedCount: Number(item.pricedCount), totalAmount: Number(item.totalAmount)
    };
  });
}

export function getBranchStocks(ownerId: number, branch: string): BranchStockItem[] {
  return sqlite.prepare(`
    SELECT bb.id, bb.branch, NULLIF(NULLIF(TRIM(bb.branchname), ''), 'branchname') AS branchName,
           b.id AS bookId, b.name AS bookName, COALESCE(bv.name, bb.name) AS volumeName,
           bb.grade, COALESCE(NULLIF(bv.isbn13,''),bv.isbn) AS isbn13, bv.cover, bv.out_of_print AS outOfPrint, bv.sold_out AS soldOut, bb.price, bb.systemmodstamp AS checkedAt,
    (SELECT l.status FROM stock_refresh_log l WHERE l.volume_id=bv.id AND l.owner_id=b.owner_id ORDER BY l.id DESC LIMIT 1) AS lastLookupStatus, bb.booklink AS bookLink, bb.purchaseurl AS purchaseUrl
    FROM (${inventoryCardsSql(true)}) bb JOIN books b ON b.id = bb.book
    LEFT JOIN book_volumes bv
      ON bv.id = bb.book_volume_id
      OR (
        bb.book_volume_id IS NULL
        AND bv.id = (
          SELECT MIN(candidate.id)
          FROM book_volumes candidate
          WHERE candidate.book = bb.book
            AND candidate.volume = bb.volume
          HAVING COUNT(*) = 1
        )
      )
    WHERE COALESCE(NULLIF(TRIM(bb.branch), ''), 'UNKNOWN') = ?
    ORDER BY ${inventoryOrder}
  `).all(ownerId, branch) as BranchStockItem[];
}
