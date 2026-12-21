export interface StockRefreshProgress {
  runId?: string | null;
  completionId?: string | null;
  mode: "REPLACE_ALL" | "APPEND_BOOK" | "REFRESH_SELECTED";
  pendingFailures?: number;
  scopeBookId: number | null;
  running: boolean;
  completed: boolean;
  failed: boolean;
  total: number;
  processed: number;
  success: number;
  empty: number;
  fail: number;
  percent: number;
  message: string;
  updatedAt: string | null;
  status: "PAUSED" | "IDLE" | "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
}

export interface StockRefreshLogEntry {
  id: number;
  bookId: number;
  bookName: string;
  volumeId: number;
  volumeName: string;
  volume: number | null;
  isbn13: string | null;
  status: "SUCCESS" | "EMPTY" | "FAILED";
  code: string;
  message: string;
  createdAt: string;
  retryable: boolean;
  resolution?: "PENDING" | "RESOLVED" | "INELIGIBLE";
  bookExists?: boolean;
  currentIsbn?: string | null;
}

export interface StockRefreshRun {
  id: number;
  runId: string;
  status: StockRefreshProgress["status"] | "ARCHIVED";
  mode: StockRefreshProgress["mode"] | null;
  processed: number | null;
  success: number | null;
  empty: number | null;
  fail: number | null;
  message: string | null;
  total: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationSeconds: number | null;
}

export interface StockRefreshLogPage {
  runs: StockRefreshRun[];
  items: StockRefreshLogEntry[];
  total: number;
  page: number;
  totalPages: number;
  pendingFailures: number;
}

export interface BranchInventoryItem {
  branch: string;
  branchName: string;
  stockCount: number;
  pricedCount: number;
  totalAmount: number;
}

export interface BranchStockItem {
  checkedAt?: string | null;
  lastLookupStatus?: string | null;
  outOfPrint: number | null;
  soldOut: number | null;
  id: number;
  branch: string | null;
  branchName: string | null;
  bookId: number;
  bookName: string | null;
  volumeName: string | null;
  grade: string | null;
  isbn13: string | null;
  cover: string | null;
  price: string | null;
  bookLink: string | null;
  purchaseUrl: string | null;
}

export type StockOffer = Pick<BranchStockItem, "id" | "branch" | "grade" | "price" | "bookLink" | "purchaseUrl">;

export type CartSelection = { id: number; offerId: string; price: string; grade: string };

export interface WorkerStatusSnapshot {
  online: boolean;
  lastSeen: string | null;
  waitingSeconds: number | null;
}
