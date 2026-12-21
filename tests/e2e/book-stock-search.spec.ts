import { openBookEditor } from "./helpers/book-editor";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import path from "node:path";
import { tmpdir } from "node:os";

async function login(page: Page, username: string) {
  await page.goto("/login");
  await page.getByLabel("아이디", { exact: true }).fill(username);
  await page.getByLabel("비밀번호", { exact: true }).fill("fixture-only-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

test("book stock search replaces eligible inventory through the worker and leaves other volumes alone", async ({ page }, testInfo) => {
  const directory = process.env.BOOKSHELF_E2E_DATA;
  if (!directory || path.dirname(directory) !== tmpdir() || !path.basename(directory).startsWith("bookshelf-e2e-")) throw new Error("Expected isolated E2E data");
  const db = new Database(path.join(directory, "bookshelf.sqlite"), { readonly: true });
  try {
    const before = db.prepare("SELECT * FROM branchbook ORDER BY id").all() as { id: number; book: number }[];
    await login(page, "fixture-book-stock");
    await page.goto("/books/4");
    const toolbar = page.locator(".volume-add-actions");
    await expect(toolbar.locator(".button")).toHaveText(["직접 추가", "알라딘에서 추가", "재고 검색"]);
    await expect(toolbar.getByRole("link", { name: "알라딘에서 추가", exact: true })).toHaveAttribute("href", "/aladin/search?bookId=4");
    for (const width of [1440, 1920, 2560, 412, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const buttons = await toolbar.locator(".button").all();
      const rects = await Promise.all(buttons.map(button => button.boundingBox()));
      const toolbarRect = await toolbar.boundingBox();
      expect(Math.abs(rects[0]!.y - rects[2]!.y)).toBeLessThan(1);
      expect(Math.abs(rects[2]!.x + rects[2]!.width - toolbarRect!.x - toolbarRect!.width)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await toolbar.screenshot({ path: testInfo.outputPath(`volume-add-actions-${width}.png`) });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = page.waitForResponse(value => value.url().endsWith("/api/books/4/stock-search") && value.request().method() === "POST");
      await toolbar.getByRole("button", { name: "재고 검색", exact: true }).click();
      expect((await response).status()).toBe(202);
      await expect(toolbar.getByRole("button", { name: "재고 검색", exact: true })).toBeDisabled();
      await expect(page.locator(".toast").filter({ hasText: "책 재고 검색 완료" })).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".page").getByText("책 재고 검색 완료", { exact: false })).toHaveCount(0);
      await expect(toolbar.getByRole("button", { name: "재고 검색", exact: true })).toBeEnabled();
      await expect(page.locator(".volume-card").first().locator(".volume-meta")).toContainText("재고 4건");
      await expect(page.locator(".volume-card").first().getByText("품절", { exact: true })).toBeVisible();
      const after = db.prepare("SELECT * FROM branchbook ORDER BY id").all() as { id: number; book: number }[];
      expect(after.filter(row => row.book === 4 && row.id <= 31)).toEqual([]);
      expect(after.filter(row => row.book !== 4)).toEqual(before.filter(row => row.book !== 4));
      expect(db.prepare("SELECT book,book_volume_id FROM branchbook WHERE id>31 AND book=4 ORDER BY id").all()).toEqual([
        { book: 4, book_volume_id: 6 }, { book: 4, book_volume_id: 6 },
        { book: 4, book_volume_id: 6 }, { book: 4, book_volume_id: 6 }
      ]);
      expect(db.prepare("SELECT mode,scope_book_id,total,processed FROM stock_refresh_job WHERE id=1").get())
        .toEqual({ mode: "APPEND_BOOK", scope_book_id: 4, total: 1, processed: 1 });
    }
    await page.setViewportSize({ width: testInfo.project.name === "desktop" ? 1440 : 320, height: 900 });
    await page.goto("/inventory?q=9780000000111");
    await expect(page.locator(".stock-card .status-sold-out:visible")).toHaveCount(3);
    const seller = page.locator(".stock-card").filter({ hasText: "판매자 · 알라딘 이름을 쓴 판매자" });
    await expect(seller).toContainText("매물 2건");
    await expect(seller.getByRole("button", { name: "장바구니 담기" })).toBeVisible();
    const stores = page.getByRole("region", { name: "지점별 재고 금액 비교" });
    await expect(stores.getByRole("link", { name: /알라딘 직배송|갱신 서울점/ })).toHaveCount(2);
    await expect(stores.getByRole("link", { name: /판매자/ })).toHaveCount(0);
    const storeTab = page.getByRole("tab", { name: "알라딘 지점", exact: true });
    const sellerTab = page.getByRole("tab", { name: "판매자 중고", exact: true });
    await expect(storeTab).toHaveAttribute("aria-selected", "true");
    const storeCount = await stores.getByRole("link").count();
    await expect(storeTab).toContainText(String(storeCount));
    await expect(sellerTab).toContainText("1");
    await sellerTab.click();
    const sellerPanel = page.getByRole("tabpanel", { name: "판매자 중고" });
    await expect(sellerPanel.getByRole("link")).toContainText("2,300원");
    await expect(sellerPanel.getByRole("link")).toHaveAttribute("href", "/inventory/branches/ALADIN_SELLER_456");
    await expect(stores).toHaveCount(0);
    await expect(seller).toBeVisible();
    await expect(page.getByRole("tablist")).toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.getByRole("region", { name: "판매자별 재고 금액 비교" }).screenshot({ path: testInfo.outputPath("seller-chart.png") });
    await sellerTab.press("ArrowLeft");
    await expect(storeTab).toBeFocused();
    await expect(stores.getByRole("link")).toHaveCount(storeCount);
    await seller.getByRole("button", { name: "구매", exact: true }).click();
    const links = page.getByRole("dialog").getByRole("link", { name: "구매", exact: true });
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAttribute("href", /ItemId=88881$/);
    await expect(links.last()).toHaveAttribute("href", /ItemId=88882$/);
    await page.keyboard.press("Escape");
    await expect(page.locator("#out-of-print summary")).toContainText("절판·품절 도서 1권");
    await page.locator("#out-of-print summary").click();
    await expect(page.locator("#out-of-print .status-sold-out")).toBeVisible();
    await page.goto("/aladin/used?isbn=9780000000111&type=seller");
    await expect(page.locator(".branch-card")).toHaveCount(1);
    await expect(page.locator(".branch-card")).toContainText("판매자 · 알라딘 이름을 쓴 판매자");
    await expect(page.getByRole("link", { name: "구매 링크", exact: true })).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expect(page.getByText("품절", { exact: true })).toBeVisible();
    await page.goto("/aladin/used?isbn=9780000000114&type=seller");
    await expect(page.locator(".branch-card")).toHaveCount(0);
    await expect(page.locator(".empty")).toContainText("일시품절은 제외합니다.");
    await expect(page.locator(".status-sold-out")).toHaveCount(0);
    await page.goto("/books/5");
    await page.getByRole("button", { name: "재고 검색", exact: true }).click();
    await expect(page.locator(".toast").filter({ hasText: "책 재고 검색 완료" })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".volume-card .status-out-of-print")).toBeVisible();
    await expect(page.locator(".volume-card .volume-meta")).toContainText("재고 0건");
    await page.goto("/inventory?q=9780000000113");
    await expect(page.locator("#out-of-print .volume-title-link")).toHaveText("다른 책 권");
    await expect(page.locator("#out-of-print .status-out-of-print")).toBeVisible();
    await expect(page.getByText("검색 조건에 맞는 중고 재고가 없습니다.")).toBeVisible();
    await page.goto("/aladin/used?isbn=9780000000113");
    await expect(page.getByText("절판", { exact: true })).toBeVisible();
    await expect(page.getByText("현재 확인되는 중고 재고가 없습니다.")).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect((await page.request.post("/api/books/1/stock-search")).status()).toBe(404);
    expect((await page.request.post("/api/books/4/stock-search", { headers: { origin: "https://untrusted.example" } })).status()).toBe(403);
  } finally { db.close(); }
});

test("book stock search preserves inventory administrator permissions", async ({ page }) => {
  expect((await page.request.post("/api/books/2/stock-search")).status()).toBe(401);
  await login(page, "fixture-user");
  await page.goto("/books/2");
  await expect(page.getByRole("button", { name: "재고 검색", exact: true })).toHaveCount(0);
  expect((await page.request.post("/api/books/2/stock-search")).status()).toBe(403);
  expect((await page.request.get("/api/books/2/stock-search")).status()).toBe(403);
});

for (const status of [401, 403, 404]) {
  test(`stock polling stops on terminal HTTP ${status} and releases the top progress bar`, async ({ page }) => {
    await login(page, "fixture-admin"); await page.goto("/books/1");
    let polls = 0;
    await page.route("**/api/books/1/stock-search", async route => {
      if (route.request().method() === "POST") await route.fulfill({ status: 202, json: { progress: {
        status: "RUNNING", mode: "APPEND_BOOK", scopeBookId: 1, message: "진행 중"
      } } });
      else { polls++; await route.fulfill({ status, json: { message: "종료 오류" } }); }
    });
    await page.getByRole("button", { name: "재고 검색", exact: true }).click();
    await expect(page.locator("#top-progress-bar")).toBeVisible();
    await expect.poll(() => polls).toBe(1);
    await expect(page.locator('.flash-error[role="alert"]')).toContainText("중단");
    await expect(page.locator("#top-progress-bar")).toBeHidden();
    await page.waitForTimeout(1800);
    expect(polls).toBe(1);
  });
}

test("stock polling retries temporary errors and stops after completion", async ({ page }) => {
  await login(page, "fixture-admin"); await page.goto("/books/1");
  let polls = 0;
  await page.route("**/api/books/1/stock-search", async route => {
    if (route.request().method() === "POST") await route.fulfill({ status: 202, json: { progress: {
      status: "RUNNING", mode: "APPEND_BOOK", scopeBookId: 1, message: "진행 중"
    } } });
    else if (++polls === 1) await route.fulfill({ status: 503, json: { message: "일시 오류" } });
    else await route.fulfill({ json: { status: "COMPLETED", mode: "APPEND_BOOK", scopeBookId: 1, message: "재시도 완료" } });
  });
  await page.getByRole("button", { name: "재고 검색", exact: true }).click();
  await expect(page.locator('.flash-error[role="alert"]')).toBeVisible();
  await expect(page.locator("#top-progress-bar")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "재시도 완료" })).toBeVisible();
  await expect(page.locator("#top-progress-bar")).toBeHidden();
  await expect(page.getByRole("button", { name: "재고 검색", exact: true })).toBeEnabled();
  expect(polls).toBe(2);
});

test("deleting a running search's book in another tab stops polling the real API", async ({ page }, testInfo) => {
  await login(page, "fixture-admin");
  const created = await page.request.post("/api/books/manual", { multipart: { payload: JSON.stringify({
    book: { name: `삭제 중 재고 검색 ${testInfo.project.name}`, author: "", description: "", type: "", totalVolume: "", coverUrl: "" },
    direct: true, targetBookId: null, selection: []
  }) } });
  expect(created.status()).toBe(201);
  const { bookId } = await created.json();
  await page.goto(`/books/${bookId}`);
  await page.getByRole("button", { name: "직접 추가", exact: true }).click();
  const add = page.getByRole("region", { name: "권 직접 추가", exact: true });
  await add.getByLabel("제목", { exact: true }).fill("검색 중 삭제할 권");
  await add.getByLabel("ISBN13", { exact: true }).fill("9780000000999");
  await add.getByRole("button", { name: "추가", exact: true }).click();
  await expect(page.locator(".volume-card")).toHaveCount(1);
  const other = await page.context().newPage();
  await other.goto(`/books/${bookId}`);
  let release!: () => void;
  const deleted = new Promise<void>(resolve => { release = resolve; });
  let polls = 0;
  await page.route(`**/api/books/${bookId}/stock-search`, async route => {
    if (route.request().method() === "GET") { polls++; await deleted; }
    await route.continue();
  });
  try {
    const start = page.waitForResponse(response => response.url().endsWith(`/api/books/${bookId}/stock-search`) && response.request().method() === "POST");
    await page.getByRole("button", { name: "재고 검색", exact: true }).click();
    expect((await start).status()).toBe(202);
    await expect(page.locator("#top-progress-bar")).toBeVisible();
    other.once("dialog", dialog => dialog.accept());
    await openBookEditor(other);
    await other.getByRole("button", { name: "책 삭제", exact: true }).click();
    await expect(other).toHaveURL(/\/books(?:\?|$)/);
    release();
    await expect(page.locator('.flash-error[role="alert"]')).toContainText("중단");
    await expect(page.locator("#top-progress-bar")).toBeHidden();
    await page.waitForTimeout(1800);
    expect(polls).toBe(1);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    await other.close();
  }
});

for (const terminal of ["COMPLETED", "FAILED", "CANCELLED"] as const) {
  test(`book detail refreshes counts and prices when an owner-wide job becomes ${terminal}`, async ({ page }) => {
    const directory = process.env.BOOKSHELF_E2E_DATA;
    if (!directory || path.dirname(directory) !== tmpdir() || !path.basename(directory).startsWith("bookshelf-e2e-")) throw new Error("Expected isolated E2E data");
    const db = new Database(path.join(directory, "bookshelf.sqlite"));
    let inserted: number | undefined;
    try {
      await login(page, "fixture-book-stock");
      // Publish a running snapshot without enqueueing a worker, then expose its terminal result.
      db.prepare("UPDATE stock_refresh_job SET requested_by=4,mode='REPLACE_ALL',scope_book_id=NULL,status='RUNNING',running=1,completed=0,failed=0,lock_token=NULL WHERE id=1").run();
      await page.goto("/books/4");
      await expect(page.getByRole("button", { name: "재고 검색", exact: true })).toBeDisabled();
      const before = db.prepare("SELECT COUNT(*) AS n FROM branchbook WHERE book_volume_id=6").get() as { n: number };
      const metadata = page.locator(".volume-card").first().locator(".volume-meta");
      await expect(metadata).toContainText(`재고 ${before.n}건`);
      inserted = Number(db.prepare("INSERT INTO branchbook(book,book_volume_id,volume,branch,branchname,name,price) VALUES(4,6,1,'REVIEW','검증점','전체 갱신 결과','123')").run().lastInsertRowid);
      let refreshes = 0;
      page.on("request", request => { if (new URL(request.url()).pathname === "/books/4" && request.headers().rsc === "1") refreshes++; });
      db.prepare("UPDATE stock_refresh_job SET status=?,running=0,completed=?,failed=?,message='전체 작업 종료' WHERE id=1").run(terminal, Number(terminal === "COMPLETED"), Number(terminal === "FAILED"));
      await expect(metadata).toContainText(`재고 ${before.n + 1}건`);
      await expect(metadata).toContainText("최저 123원");
      await expect(page.getByRole("button", { name: "재고 검색", exact: true })).toBeEnabled();
      expect(refreshes).toBe(1);
    } finally {
      if (inserted !== undefined) db.prepare("DELETE FROM branchbook WHERE id=?").run(inserted);
      db.prepare("UPDATE stock_refresh_job SET status='IDLE',running=0,completed=0,failed=0,requested_by=NULL,mode='REPLACE_ALL',scope_book_id=NULL,lock_token=NULL WHERE id=1").run();
      db.close();
    }
  });
}
