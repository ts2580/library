import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";

test("branch stock purchase buttons use product links and retain listing links when product links are missing", async ({ page }, testInfo) => {
  const directory = process.env.BOOKSHELF_E2E_DATA;
  if (!directory || path.dirname(directory) !== tmpdir() || !path.basename(directory).startsWith("bookshelf-e2e-")) throw new Error("Expected isolated E2E data");
  const db = new Database(path.join(directory, "bookshelf.sqlite"));
  db.pragma("foreign_keys=ON");
  const username = `branch-purchase-${randomUUID()}`;
  const owner = Number(db.prepare("INSERT INTO member(username,password_hash,role) SELECT ?,password_hash,'ADMIN' FROM member WHERE id=1").run(username).lastInsertRowid);
  const listing = "https://www.aladin.co.kr/shop/UsedShop/wuseditemall.aspx?ItemId=fixture&OffCode=SEOUL";
  const product = "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=offer-a";
  const cases = [
    { name: "개별 구매 주소", purchase: product, listing, expected: product },
    { name: "지점 조회 주소만 있음", purchase: null, listing, expected: listing },
    { name: "상대 구매 주소", purchase: "/shop/wproduct.aspx?ItemId=offer-b", listing, expected: "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=offer-b" },
    { name: "잘못된 개별 주소", purchase: "javascript:alert(1)", listing, expected: listing },
    { name: "구매 주소 없음", purchase: null, listing: null, expected: null }
  ];
  for (const [index, entry] of cases.entries()) {
    const book = Number(db.prepare("INSERT INTO books(name,owner_id) VALUES('지점 구매 버튼 검증',?)").run(owner).lastInsertRowid);
    const volume = Number(db.prepare("INSERT INTO book_volumes(book,volume,name,isbn13) VALUES(?,?,?,'9780000000193')").run(book, index + 1, entry.name).lastInsertRowid);
    db.prepare("INSERT INTO branchbook(book,book_volume_id,volume,name,branch,branchname,price,booklink,purchaseurl) VALUES(?,?,?,?,'SEOUL','서울점','1700',?,?)")
      .run(book, volume, index + 1, entry.name, entry.listing, entry.purchase);
  }
  try {
    await page.goto("/login");
    await page.getByLabel("아이디", { exact: true }).fill(username);
    await page.getByLabel("비밀번호", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    for (const route of ["/inventory", "/inventory/branches/SEOUL"]) {
      await page.goto(route);
      for (const entry of cases) {
        const card = page.locator(".stock-card").filter({ has: page.getByRole("link", { name: entry.name, exact: true }) });
        const purchase = card.getByRole("link", { name: "구매", exact: true });
        if (entry.expected) {
          await expect(purchase, entry.name).toHaveAttribute("href", entry.expected);
          await expect(purchase).toHaveAttribute("target", "_blank");
        } else {
          await expect(purchase).toHaveCount(0);
          await expect(card).toContainText("구매 링크 없음");
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath("branch-purchase-links.png"), fullPage: true });
  } finally {
    await page.close();
    db.prepare("DELETE FROM books WHERE owner_id=?").run(owner);
    db.prepare("DELETE FROM member WHERE id=?").run(owner);
    db.close();
  }
});

test("submits different stock cards concurrently and recognizes both on the branch page", async ({ page }) => {
  const db = new Database(path.join(process.env.BOOKSHELF_E2E_DATA!, "bookshelf.sqlite"));
  const token = randomUUID();
  const user = "cart-" + token;
  db.pragma("foreign_keys=ON");
  const owner = db.prepare("INSERT INTO member(username,password_hash,role) SELECT ?,password_hash,'ADMIN' FROM member WHERE id=1").run(user).lastInsertRowid;
  const book = db.prepare("INSERT INTO books(name,owner_id) VALUES('장바구니 테스트',?)").run(owner).lastInsertRowid;
  db.prepare("INSERT INTO branchbook(book,branch,branchname,grade,price,purchaseurl) VALUES(?,'ALADIN_STORE_123','서울점','중','3,700','/shop/wproduct.aspx?ItemId=9387111')").run(book);
  const secondBook = db.prepare("INSERT INTO books(name,owner_id) VALUES('중첩 등급 테스트',?)").run(owner).lastInsertRowid;
  db.prepare("INSERT INTO branchbook(book,branch,branchname,grade,price,purchaseurl) VALUES(?,'ALADIN_STORE_123','서울점','최상최상','4,200','/shop/wproduct.aspx?ItemId=9387112')").run(secondBook);
  try {
    await page.goto("/login");
    await page.getByLabel("아이디", { exact: true }).fill(user);
    await page.getByLabel("비밀번호", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goto("/profile");
    await page.getByLabel("알라딘 쿠키", { exact: true }).fill("demo=cart-" + token);
    await page.getByRole("button", { name: "쿠키 저장" }).click();
    await expect(page.getByRole("button", { name: "쿠키 삭제" })).toBeVisible();
    await page.getByLabel("알라딘 쿠키", { exact: true }).fill("demo=expired");
    await page.getByRole("button", { name: "쿠키 교체" }).click();
    await expect(page.locator(".flash-error")).toContainText("알라딘 로그인 쿠키가 만료");
    await page.goto("/inventory");
    await expect(page.locator(".stock-card .chip", { hasText: /^최상$/ })).toHaveCount(1);
    let requests = 0;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/inventory/cart", async route => {
      requests++;
      await hold;
      await route.continue();
    });
    try {
      for (const card of await page.locator(".stock-card").all()) {
        await card.getByRole("button", { name: "장바구니 담기" }).click();
      }
      await expect.poll(() => requests).toBe(2);
      await expect(page.getByRole("button", { name: "담는 중…" })).toHaveCount(2);
    } finally { release(); }
    await expect(page.getByText("알라딘 장바구니에 한 권 담았습니다.")).toHaveCount(2);
    await page.goto("/inventory/branches/ALADIN_STORE_123");
    for (const card of await page.locator(".stock-card").all()) {
      await card.getByRole("button", { name: "장바구니 담기" }).click();
    }
    await expect(page.getByText("이미 장바구니에 있습니다.")).toHaveCount(2);
    const legacy = db.prepare("UPDATE branchbook SET branch=NULL WHERE book=? RETURNING id").get(book) as { id: number };
    await page.goto("/inventory");
    const card = page.locator(".stock-card").filter({ hasText: "장바구니 테스트" });
    await expect(card.getByRole("link", { name: "구매", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "장바구니 담기" })).toHaveCount(0);
    const response = await page.request.post("/api/inventory/cart", {
      headers: { origin: new URL(page.url()).origin },
      data: { id: legacy.id, offerId: "9387111", price: "3,700", grade: "중" }
    });
    expect(response.status()).toBe(400);

  } finally {
    await page.close();
    db.prepare("DELETE FROM books WHERE owner_id=?").run(owner);
    db.prepare("DELETE FROM member WHERE id=?").run(owner);
    db.close();
  }
});

test("selects an exact offer from a volume and keeps its sibling in the same branch", async ({ page }) => {
  const db = new Database(path.join(process.env.BOOKSHELF_E2E_DATA!, "bookshelf.sqlite"));
  db.pragma("foreign_keys=ON");
  const token = randomUUID();
  const user = "series-" + token;
  const owner = db.prepare("INSERT INTO member(username,password_hash,role) SELECT ?,password_hash,'ADMIN' FROM member WHERE id=1").run(user).lastInsertRowid;
  const book = db.prepare("INSERT INTO books(name,owner_id) VALUES('시리즈',?)").run(owner).lastInsertRowid;
  const addVolume = db.prepare("INSERT INTO book_volumes(book,volume,name) VALUES(?,?,?)");
  const a = addVolume.run(book, 1, "시리즈 첫 권").lastInsertRowid;
  const b = addVolume.run(book, 2, "시리즈 둘째 권").lastInsertRowid;
  const addOffer = db.prepare("INSERT INTO branchbook(book,book_volume_id,branch,branchname,grade,price,purchaseurl) VALUES(?,?,'ALADIN_STORE_123','서울점',?,?,?)");
  addOffer.run(book, a, "중", "3,700", "/shop/wproduct.aspx?ItemId=9387111");
  const chosen = Number(addOffer.run(book, a, "최상", "4,200", "/shop/wproduct.aspx?ItemId=9387112").lastInsertRowid);
  addOffer.run(book, b, "상", "4,000", "/shop/wproduct.aspx?ItemId=9387113");
  try {
    await page.goto("/login");
    await page.getByLabel("아이디", { exact: true }).fill(user);
    await page.getByLabel("비밀번호", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goto("/profile");
    await page.getByLabel("알라딘 쿠키", { exact: true }).fill("demo=cart-" + token);
    await page.getByRole("button", { name: "쿠키 저장" }).click();
    await expect(page.getByRole("button", { name: "쿠키 삭제" })).toBeVisible();
    const requests: unknown[] = [];
    page.on("request", req => { if (req.url().endsWith("/api/inventory/cart")) requests.push(req.postDataJSON()); });
    for (const route of ["/inventory", "/inventory/branches/ALADIN_STORE_123"]) {
      await page.goto(route);
      await expect(page.locator(".stock-card")).toHaveCount(2);
      const first = page.locator(".stock-card").filter({ hasText: "시리즈 첫 권" });
      await expect(first).toContainText("매물 2건");
      await first.getByRole("button", { name: "구매", exact: true }).click();
      const chooser = page.getByRole("dialog", { name: "매물 선택" });
      await expect(chooser.getByRole("link", { name: "구매" })).toHaveCount(2);
      await expect(chooser.getByRole("link", { name: "구매" }).nth(1)).toHaveAttribute("href", /ItemId=9387112$/);
      await chooser.getByRole("button", { name: "구매 닫기" }).click();
      await expect(page.locator(".stock-card").filter({ hasText: "시리즈 둘째 권" }).getByRole("link", { name: "구매" })).toBeVisible();
    }
    await page.locator(".stock-card").filter({ hasText: "시리즈 첫 권" }).getByRole("button", { name: "장바구니 담기" }).click();
    const chooser = page.getByRole("dialog", { name: "매물 선택" });
    const row = chooser.locator(".button-row").filter({ hasText: "매물 9387112" });
    await expect(row).toContainText("최상");
    await expect(row).toContainText("4,200원");
    expect(requests).toEqual([]);
    await row.getByRole("button", { name: "장바구니 담기" }).click();
    await expect(row.getByRole("status")).toHaveText("알라딘 장바구니에 한 권 담았습니다.");
    expect(requests).toEqual([{ id: chosen, offerId: "9387112", grade: "최상", price: "4,200" }]);
    expect(await chooser.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true);
  } finally {
    await page.close();
    db.prepare("DELETE FROM books WHERE owner_id=?").run(owner);
    db.prepare("DELETE FROM member WHERE id=?").run(owner);
    db.close();
  }
});

test("adds only the chosen seller offer and detects it again on the seller page", async ({ page }, testInfo) => {
  const db = new Database(path.join(process.env.BOOKSHELF_E2E_DATA!, "bookshelf.sqlite"));
  db.pragma("foreign_keys=ON");
  const user = "cart-seller-" + randomUUID();
  const owner = db.prepare("INSERT INTO member(username,password_hash,role) SELECT ?,password_hash,'ADMIN' FROM member WHERE id=1").run(user).lastInsertRowid;
  const book = db.prepare("INSERT INTO books(name,owner_id) VALUES('판매자 중고 담기',?)").run(owner).lastInsertRowid;
  const volume = db.prepare("INSERT INTO book_volumes(book,volume,name,sold_out) VALUES(?,1,'품절 도서',1)").run(book).lastInsertRowid;
  const insert = db.prepare(`INSERT INTO branchbook(book,book_volume_id,branch,branchname,grade,price,purchaseurl)
    VALUES(?,?,'ALADIN_SELLER_456','판매자 · 테스트 판매자','상','2,300',?)`);
  const first = insert.run(book, volume, "/shop/wproduct.aspx?ItemId=88881").lastInsertRowid;
  const chosen = insert.run(book, volume, "/shop/wproduct.aspx?ItemId=88882").lastInsertRowid;
  try {
    await page.goto("/login");
    await page.getByLabel("아이디", { exact: true }).fill(user);
    await page.getByLabel("비밀번호", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goto("/profile");
    await page.getByLabel("알라딘 쿠키", { exact: true }).fill("demo=" + user);
    await page.getByRole("button", { name: "쿠키 저장" }).click();
    await expect(page.getByRole("button", { name: "쿠키 삭제" })).toBeVisible();
    const requests: unknown[] = [];
    page.on("request", req => { if (req.url().endsWith("/api/inventory/cart")) requests.push(req.postDataJSON()); });
    await page.goto("/inventory");
    const card = page.locator(".stock-card").filter({ hasText: "판매자 · 테스트 판매자" });
    await card.getByRole("button", { name: "장바구니 담기" }).click();
    const dialog = page.getByRole("dialog", { name: "매물 선택" });
    await expect(dialog.getByRole("button", { name: "장바구니 담기", exact: true })).toHaveCount(2);
    expect(requests).toEqual([]);
    const row = dialog.locator(".button-row").filter({ hasText: "매물 88882" });
    await row.getByRole("button", { name: "장바구니 담기" }).click();
    await expect(row.getByRole("status")).toHaveText("알라딘 장바구니에 한 권 담았습니다.");
    expect(requests).toEqual([{ id: chosen, offerId: "88882", price: "2,300", grade: "상" }]);
    await page.keyboard.press("Escape");
    db.prepare("DELETE FROM branchbook WHERE id=?").run(first);
    await page.getByRole("tab", { name: "판매자 중고" }).click();
    await page.getByRole("tabpanel").getByRole("link", { name: /테스트 판매자/ }).click();
    await expect(page).toHaveURL(/\/inventory\/branches\/ALADIN_SELLER_456$/);
    await card.getByRole("button", { name: "장바구니 담기" }).click();
    await expect(card.getByRole("status")).toHaveText("이미 장바구니에 있습니다.");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await card.screenshot({ path: testInfo.outputPath("seller-cart.png") });
  } finally {
    await page.close();
    db.prepare("DELETE FROM books WHERE owner_id=?").run(owner);
    db.prepare("DELETE FROM member WHERE id=?").run(owner);
    db.close();
  }
});
