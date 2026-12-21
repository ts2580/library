import { afterAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { productPage, searchPage, usedPage, accountCartPage } from "../fixtures/aladin-pages.mjs";

vi.mock("server-only", () => ({}));
const directory = mkdtempSync(path.join(tmpdir(), "bookshelf-cookie-test-"));
process.env.BOOKSHELF_DATA_DIR = directory;
process.env.BOOKSHELF_DB_PATH = path.join(directory, "test.sqlite");
process.env.ALADIN_PAGE_INTERVAL_MS = "0";
const { sqlite } = await import("@/db");
const { lookupUsedStocks, searchAladinBooks, hydrateAladinItem } = await import("@/features/aladin/service");

afterAll(() => { vi.unstubAllGlobals(); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });

it("sends each owner's saved cookie only on scoped Aladin requests and observes replacement and removal", async () => {
  const { saveWorkerCookie, deleteWorkerCookie, workerCookieOwner } = await import("@/features/aladin/worker-cookie");
  const { aladinHtml } = await import("@/features/aladin/client");
  sqlite.exec("INSERT INTO member(id,username,password_hash) VALUES(81,'cookie-owner','unused'),(82,'second-owner','unused')");
  const book = { itemId: "733", isbn13: "9788989571146", title: "재고 테스트", author: "저자", pubDate: "2000-01-01" };
  const restricted = "<script>if(confirm('19세 이상만 이용할 수 있는 상품')) location.href='/login/wlogin.aspx?isAdult=1';</script>";
  const sent: Array<[string, string | null]> = [];
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    const cookie = new Headers(options.headers).get("cookie");
    if (url.pathname === "/cs_center/wcs_faq_list.aspx") return new Response(accountCartPage("", !!cookie));
    expect(options.redirect).toBe(cookie ? "manual" : "error");
    sent.push([url.pathname, cookie]);
    const html = !cookie ? restricted : url.pathname.startsWith("/search/") ? searchPage([book])
      : url.pathname === "/shop/wproduct.aspx" ? productPage(book) : usedPage(book.itemId);
    return new Response(html, { headers: { "content-type": "text/html" } });
  });
  await saveWorkerCookie(81, 'Cookie: session=fixture-one; preference="yes"');
  await saveWorkerCookie(82, [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.aladin.co.kr\tTRUE\t/\tTRUE\t0\tsession\tfixture-two",
    "www.aladin.co.kr\tFALSE\t/shop\tTRUE\t0\tshop\tstore",
    "example.org\tFALSE\t/\tTRUE\t0\tother\texcluded",
    ".aladin.co.kr\tTRUE\t/\tTRUE\t1\told\texpired",
    "www.aladin.co.kr\tFALSE\t/other\tTRUE\t0\tempty\t"
  ].join("\n"));
  const lookup = (owner: number) => lookupUsedStocks(book.isbn13, undefined, "inventory", undefined, owner);
  expect((await Promise.all([lookup(81), lookup(82)])).every(result => result.successful)).toBe(true);
  expect(sent.filter(([, cookie]) => cookie === 'session=fixture-one; preference="yes"')).toHaveLength(3);
  expect(sent.filter(([page, cookie]) => page.startsWith("/shop/") && cookie === "shop=store; session=fixture-two")).toHaveLength(2);
  expect(sent).toContainEqual(["/search/wsearchresult.aspx", "session=fixture-two"]);
  expect(sqlite.prepare("SELECT 1 FROM aladin_inventory_product WHERE isbn=?").get(book.isbn13)).toBeUndefined();
  const interactive = () => lookupUsedStocks(book.isbn13, undefined, "interactive", undefined, 81);
  expect(await interactive()).toMatchObject({ successful: true });
  await saveWorkerCookie(81, "session=replaced");
  for (const malformed of ['pref="half', 'pref=half"', 'pref="a"b"', 'pref="a;b"']) {
    await expect(saveWorkerCookie(81, malformed)).rejects.toMatchObject({ code: "INVALID_ALADIN_COOKIE" });
  }
  await expect(saveWorkerCookie(81, "session=bad\r\nX-Header: bad")).rejects.toThrow();
  expect(await lookup(81)).toMatchObject({ successful: true });
  expect(sent.at(-1)?.[1]).toBe("session=replaced");
  for (const url of ["https://aladin.co.kr/shop/wproduct.aspx", "https://www.aladin.co.kr/login/wlogin.aspx"]) {
    await expect(workerCookieOwner.run(81, () => aladinHtml(url, "inventory"))).rejects.toThrow("허용되지 않은");
  }
  deleteWorkerCookie(81);
  expect(await lookup(81)).toMatchObject({ successful: false, errorCode: "ALADIN_ADULT_LOGIN_REQUIRED" });
});

it("isolates authenticated search and product covers from the shared cache", async () => {
  const { saveWorkerCookie, deleteWorkerCookie } = await import("@/features/aladin/worker-cookie");
  sqlite.exec("INSERT INTO member(id,username,password_hash) VALUES(91,'cover-cookie','unused'),(92,'public-covers','unused')");
  const masked = "https://image.aladin.co.kr/img/19book_150cover.jpg";
  const actual = "https://image.aladin.co.kr/product/91/cover200/91.jpg";
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    expect(url.origin).toBe("https://www.aladin.co.kr");
    const signedIn = new Headers(options.headers).get("cookie") === "session=cover-fixture";
    if (url.pathname === "/cs_center/wcs_faq_list.aspx") return new Response(accountCartPage("", signedIn));
    const item = { itemId: "341", title: "쿠키 표지 테스트", cover: signedIn ? actual : masked };
    const html = url.pathname.startsWith("/search/") ? searchPage([item]) : productPage(item);
    return new Response(html, { headers: { "content-type": "text/html" } });
  });
  const search = async (ownerId: number, cover = "Big") =>
    (await searchAladinBooks({ query: "쿠키 표지 테스트", cover }, { ownerId })).items[0]!;
  const anonymousItem = await search(92);
  expect((await hydrateAladinItem(anonymousItem, 92)).cover).toBe(masked);
  await saveWorkerCookie(91, "# Netscape HTTP Cookie File\n.aladin.co.kr\tTRUE\t/\tTRUE\t0\tsession\tcover-fixture");
  const [owner, other] = await Promise.all([search(91), search(92)]);
  expect(owner.cover).toBe(actual.replace("cover200", "cover500"));
  expect(other.cover).toBe(masked);
  expect((await hydrateAladinItem(owner, 91)).cover).toBe(actual);
  expect((await search(91, "None")).cover).toBeNull();
  deleteWorkerCookie(91);
  expect((await search(91)).cover).toBe(masked);
  expect((await hydrateAladinItem(owner, 91)).cover).toBe(masked);
});

it("checks the exact offer and signed-in basket and never repeats an uncertain cart write", async () => {
  const { addStockToBasket } = await import("@/features/inventory/cart");
  const { saveWorkerCookie } = await import("@/features/aladin/worker-cookie");
  const { usedCartProduct } = await import("../fixtures/aladin-pages.mjs");
  sqlite.exec(`INSERT INTO member(id,username,password_hash) VALUES(93,'cart-owner','unused');
    INSERT INTO books(id,owner_id) VALUES(93,93);
    INSERT INTO branchbook(id,book,branch,grade,price,purchaseurl) VALUES
      (93,93,'ALADIN_STORE_123','중','3,700','/shop/wproduct.aspx?ItemId=456')`);
  const selection = { id: 93, offerId: "456", price: "3,700", grade: "중" };
  const code = "U000000456";
  let cartCode = "", writes = 0, signedIn = true, standby = false, loseResponse = false, price = 3700;
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    expect(url.origin).toBe("https://www.aladin.co.kr");
    expect(options.redirect).toBe("manual");
    expect(new Headers(options.headers).get("cookie")).toBe("session=cart");
    if (url.pathname === "/cs_center/wcs_faq_list.aspx") return new Response(accountCartPage("", signedIn));
    if (url.pathname === "/shop/wproduct.aspx") return new Response(usedCartProduct("456", code, price));
    if (url.pathname === "/shop/wbasket.aspx") return new Response(accountCartPage(cartCode, signedIn));
    expect(url.pathname).toBe("/shop/BasketAjax.aspx");
    expect(url.searchParams.get("isbn")).toBe(code);
    if (url.searchParams.get("method") === "standbyrequire") return Response.json({ Success: "true", StandbyEnabled: standby });
    expect(url.searchParams.get("method")).toBe("basketaddwithexistcheck");
    expect(url.searchParams.get("qty")).toBe("1");
    writes++;
    cartCode = code;
    if (loseResponse) throw new TypeError("network disconnected");
    return Response.json({ Success: "true", Canceled: false, Exist: "false" });
  });
  const add = () => addStockToBasket(93, selection);
  await expect(addStockToBasket(92, selection)).rejects.toThrow("재고가 변경");
  await expect(add()).rejects.toThrow("쿠키를 먼저");
  sqlite.prepare("UPDATE branchbook SET branch=NULL WHERE id=?").run(selection.id);
  await expect(add()).rejects.toMatchObject({ status: 400 });
  sqlite.prepare("UPDATE branchbook SET branch='ALADIN_STORE_123' WHERE id=?").run(selection.id);
  await saveWorkerCookie(93, "session=cart");
  signedIn = false;
  await expect(add()).rejects.toThrow("로그인 쿠키가 만료");
  signedIn = true; price = 3800;
  await expect(add()).rejects.toThrow("현재 가격 3,800원");
  price = 3700; standby = true;
  await expect(add()).rejects.toThrow("대기");
  expect(writes).toBe(0);
  standby = false;
  expect((await Promise.all([add(), add()])).sort()).toEqual(["added", "exists"]);
  expect(writes).toBe(1);
  cartCode = ""; loseResponse = true;
  await expect(add()).rejects.toThrow("결과를 확인하지");
  expect(writes).toBe(2);
  await expect(add()).resolves.toBe("exists");
  expect(writes).toBe(2);
});

it("validates the marketplace seller field before sending a cart request", async () => {
  const { addStockToBasket } = await import("@/features/inventory/cart");
  const { saveWorkerCookie } = await import("@/features/aladin/worker-cookie");
  const { usedCartProduct } = await import("../fixtures/aladin-pages.mjs");
  sqlite.exec(`INSERT INTO member(id,username,password_hash) VALUES(881,'seller-cart','unused');
    INSERT INTO books(id,owner_id) VALUES(881,881);
    INSERT INTO branchbook(id,book,branch,grade,price,purchaseurl) VALUES
      (881,881,'ALADIN_SELLER_456','상','2,300','/shop/wproduct.aspx?ItemId=88882')`);
  const add = () => addStockToBasket(881, { id: 881, offerId: "88882", price: "2,300", grade: "상" });
  const product = usedCartProduct("88882", "U000088882", 2300, "상", "456");
  let html = product;
  const commands: string[] = [];
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname === "/shop/wproduct.aspx") return new Response(html);
    if (url.pathname === "/shop/BasketAjax.aspx") commands.push(url.search);
    return new Response(accountCartPage(""));
  });
  await saveWorkerCookie(881, "session=seller-test");
  for (html of [
    product.replace("SC=456", "SC=789").replace("상품 상태", '<a href="/shop/usedshop/wshopitem.aspx?SC=456"></a>상품 상태'),
    product.replace("SC=456", "SC=456&SC=789"),
    product.replace('href="/shop/usedshop', 'href="https://other.example/shop/usedshop'),
    product.replace(">판매자<", ">다른 정보<")
  ]) await expect(add()).rejects.toThrow("선택한 판매자");
  html = product.replace("2300", "2800");
  await expect(add()).rejects.toThrow("가격이 달라졌습니다");
  html = product.replace(">상<", ">중<");
  await expect(add()).rejects.toThrow("등급이 달라졌습니다");
  html = product.replace("ItemId=88882", "ItemId=88881");
  await expect(add()).rejects.toThrow("중고 매물을 확인하지");
  expect(commands).toEqual([]);
});

it("rejects invalid or unverifiable replacement cookies and detects sign-out during catalog reads", async () => {
  const { saveWorkerCookie, inventoryCookieHeader, hasWorkerCookie } = await import("@/features/aladin/worker-cookie");
  const { loginCheckUrl } = await import("@/features/aladin/cookie-auth");
  const owner = 94;
  sqlite.prepare("INSERT INTO member(id,username,password_hash) VALUES(?,'cookie-expiry','unused')").run(owner);
  let response = "invalid";
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname !== loginCheckUrl.pathname) return new Response(accountCartPage("", false), { headers: { "content-type": "text/html" } });
    if (response === "error") return new Response("temporary error", { status: 503 });
    if (response === "redirect") return new Response(null, { status: 302, headers: { location: "/login/wlogin.aspx" } });
    if (response === "unknown") return new Response("unknown page");
    return new Response(accountCartPage("", response === "valid"));
  });
  await expect(saveWorkerCookie(owner, "SID=test")).rejects.toMatchObject({ code: "ALADIN_COOKIE_INVALID" });
  expect(hasWorkerCookie(owner)).toBe(false);
  response = "valid";
  await saveWorkerCookie(owner, "SID=original");
  for (const state of ["invalid", "redirect", "error", "unknown"]) {
    response = state;
    await expect(saveWorkerCookie(owner, "SID=replacement")).rejects.toMatchObject({
      code: ["invalid", "redirect"].includes(state) ? "ALADIN_COOKIE_INVALID" : "ALADIN_LOGIN_UNAVAILABLE"
    });
    expect(inventoryCookieHeader(owner, loginCheckUrl)).toBe("SID=original");
  }
  await expect(searchAladinBooks({ query: "session expired" }, { ownerId: owner })).rejects.toMatchObject({ code: "ALADIN_COOKIE_INVALID" });
  expect(await lookupUsedStocks("9788989571146", undefined, "inventory", undefined, owner)).toMatchObject({ successful: false, errorCode: "ALADIN_COOKIE_INVALID" });
});

it("overlaps different cart writes but issues only one write per offer for concurrent repeat clicks", async () => {
  const { addStockToBasket } = await import("@/features/inventory/cart");
  const { saveWorkerCookie } = await import("@/features/aladin/worker-cookie");
  const { usedCartProduct } = await import("../fixtures/aladin-pages.mjs");
  const owner = 95;
  const ids = [510, 511];
  sqlite.prepare("INSERT INTO member(id,username,password_hash) VALUES(?,'parallel-cart','unused')").run(owner);
  for (const id of ids) {
    sqlite.prepare("INSERT INTO books(id,owner_id) VALUES(?,?)").run(id, owner);
    sqlite.prepare("INSERT INTO branchbook(id,book,branch,grade,price,purchaseurl) VALUES(?,?,'ALADIN_STORE_123','최상최상','4,200',?)")
      .run(id, id, "/shop/wproduct.aspx?ItemId=" + id);
  }
  const contents = new Set<string>();
  const writes: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname === "/cs_center/wcs_faq_list.aspx" || url.pathname === "/shop/wbasket.aspx") return new Response(accountCartPage([...contents]));
    if (url.pathname === "/shop/wproduct.aspx") {
      const id = url.searchParams.get("ItemId")!;
      return new Response(usedCartProduct(id, "U" + id.padStart(9, "0"), 4200, "최상"));
    }
    if (url.searchParams.get("method") === "standbyrequire") return Response.json({ Success: true, StandbyEnabled: false });
    expect(url.searchParams.get("method")).toBe("basketaddwithexistcheck");
    const code = url.searchParams.get("isbn")!;
    writes.push(code);
    await hold;
    contents.add(code);
    return Response.json({ Success: true, Exist: false });
  });
  await saveWorkerCookie(owner, "session=parallel");
  const { aladinHtml } = await import("@/features/aladin/client");
  const operations = [510, 510, 511].map(id => addStockToBasket(owner, { id, offerId: String(id), price: "4,200", grade: "최상" }));
  try {
    await vi.waitFor(() => expect([...writes].sort()).toEqual(["U000000510", "U000000511"]));
    const previousFetch = fetch;
    const search = vi.fn(async () => new Response("search", { headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", (url: URL, options: RequestInit) =>
      url.pathname === "/search/wsearchresult.aspx" ? search() : previousFetch(url, options));
    const pending = aladinHtml("https://www.aladin.co.kr/search/wsearchresult.aspx");
    try {
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(search).not.toHaveBeenCalled();
    } finally { release(); await pending; }
    expect(search).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await Promise.allSettled(operations);
  }
  expect((await Promise.all(operations)).sort()).toEqual(["added", "added", "exists"]);
  expect(writes).toHaveLength(2);
});

it("refreshes due homepage sessions once, using only applicable cookies and the current schedule", async () => {
  const { saveWorkerCookie, deleteWorkerCookie, refreshDueCookieHomes } = await import("@/features/aladin/worker-cookie");
  const owner = 97, deleted = 98;
  sqlite.exec("INSERT INTO member(id,username,password_hash) VALUES(97,'hourly-home','unused'),(98,'deleted-home','unused')");
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/cs_center/wcs_faq_list.aspx") return new Response(accountCartPage(""));
    expect(url.href).toBe("https://www.aladin.co.kr/home/welcome.aspx");
    expect(init).toMatchObject({ cache: "no-store", redirect: "manual" });
    requests.push(new Headers(init.headers).get("cookie")!);
    return new Response("homepage");
  });
  const hour = 60 * 60 * 1000;
  const refresh = () => refreshDueCookieHomes(new AbortController().signal);
  const due = sqlite.prepare("UPDATE aladin_worker_cookie SET last_home_request_at=? WHERE owner_id=?");
  await saveWorkerCookie(owner, [
    ".aladin.co.kr\tTRUE\t/\tTRUE\t0\tsession\thome",
    ".aladin.co.kr\tTRUE\t/shop\tTRUE\t0\tselection\tshop",
  ].join("\n"));
  await saveWorkerCookie(deleted, "session=deleted");
  await refresh();
  expect(requests).toEqual([]);
  due.run(Date.now() - hour, owner);
  due.run(Date.now() - hour, deleted);
  deleteWorkerCookie(deleted);
  await Promise.all([refresh(), refresh()]);
  await refresh();
  expect(requests).toEqual(["session=home"]);
  due.run(Date.now() - hour, owner);
  await saveWorkerCookie(owner, "session=replaced");
  await refresh();
  expect(requests).toHaveLength(1);
  due.run(Date.now() - hour, owner);
  await refresh();
  expect(requests).toEqual(["session=home", "session=replaced"]);
});

it("propagates a fallback login check's 429 and shares Retry-After with subsequent inventory requests", async () => {
  const { saveWorkerCookie, workerCookieOwner } = await import("@/features/aladin/worker-cookie");
  const { aladinHtml } = await import("@/features/aladin/client");
  const owner = 96;
  sqlite.prepare("INSERT INTO member(id,username,password_hash) VALUES(?,'limited-owner','unused')").run(owner);
  vi.stubGlobal("fetch", async () => new Response(accountCartPage("")));
  await saveWorkerCookie(owner, "session=limited");
  const request = vi.fn(async (url: URL) => url.pathname.startsWith("/cs_center/")
    ? new Response(null, { status: 429, headers: { "retry-after": "60" } })
    : new Response("상품", { headers: { "content-type": "text/html" } }));
  vi.stubGlobal("fetch", request);
  const product = "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=456";
  await expect(workerCookieOwner.run(owner, () => aladinHtml(product, "inventory"))).rejects.toMatchObject({ code: "ALADIN_RATE_LIMIT" });
  expect(request).toHaveBeenCalledTimes(2);
  await expect(aladinHtml(product, "inventory")).rejects.toMatchObject({ code: "ALADIN_RATE_LIMIT" });
  expect(request).toHaveBeenCalledTimes(2);
  await expect(aladinHtml(product)).resolves.toBe("상품");
});
