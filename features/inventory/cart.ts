import "server-only";
import { load } from "cheerio";
import path from "node:path";
import { sqlite } from "@/db";
import { normalizedUsedGrade } from "@/features/aladin/grade";
import { aladinRequest } from "@/features/aladin/transport";
import { readAladinBody } from "@/features/aladin/response";
import { expiredCookie, loginState, loginRejected } from "@/features/aladin/cookie-auth";
import { withRequestGate } from "@/features/aladin/request-gate";
import { hasWorkerCookie, inventoryCookieHeader } from "@/features/aladin/worker-cookie";
import type { BranchStockItem, CartSelection } from "@/features/inventory/types";
import { hasCartDetails, usedOfferId } from "@/features/inventory/purchase-url";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

const origin = "https://www.aladin.co.kr";
const basket = new URL("/shop/wbasket.aspx", origin);
const ajax = new URL("/shop/BasketAjax.aspx", origin);
const unknownResult = "담기 결과를 확인하지 못했습니다. 알라딘 장바구니를 확인해 주세요.";
type Stock = Pick<BranchStockItem, "purchaseUrl" | "branch" | "price" | "grade">;

async function read(url: URL, cookie: string, json = false, beforeSend?: () => void) {
  return aladinRequest("interactive", () => {
    beforeSend?.();
    return fetch(url, {
      headers: { cookie, accept: json ? "application/json" : "text/html" },
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(10000)
    });
  }, async response => {
    if (!response.ok) {
      await response.body?.cancel();
      if (loginRejected(response)) throw expiredCookie();
      throw new AppError("알라딘 요청을 완료하지 못했습니다.");
    }
    return readAladinBody(response, json ? 32768 : 4 * 1024 * 1024);
  });
}

export function readOfferCode(html: string, stock: Stock, offerId: string) {
  if (!hasCartDetails(stock)) throw new AppError("매물의 판매처·가격·등급을 확인할 수 없습니다. 재고를 갱신해 주세요.");
  const $ = load(html);
  const code = $(".hd_ISBN").first().val();
  const cartLink = $(".Ere_btn_cart a").first().attr("href");
  const price = $('meta[property="og:price"]').attr("content");
  const grade = $(".info_list .Litem").filter((_, el) => $(el).text().trim() === "상품 상태").next(".Ritem").text().trim();
  if (usedOfferId($('meta[property="og:url"]').attr("content")) !== offerId ||
      typeof code !== "string" || !/^U[0-9A-Z]{9}$/i.test(code) || !cartLink ||
      new URL(cartLink, origin).href !== basket.href + "?AddBook=" + code) {
    throw new AppError("현재 담을 수 있는 중고 매물을 확인하지 못했습니다. 구매 링크에서 판매 상태를 확인해 주세요.");
  }
  const savedGrade = normalizedUsedGrade(stock.grade);
  if (!price || !/^\d+$/.test(price) || !grade) throw new AppError("매물의 현재 가격·등급을 확인하지 못했습니다.");
  if (price !== stock.price.replaceAll(",", "")) {
    throw new AppError(`가격이 달라졌습니다. 저장 가격 ${stock.price}원, 현재 가격 ${Number(price).toLocaleString("ko-KR")}원입니다. 재고를 갱신해 주세요.`);
  }
  if (grade !== savedGrade) {
    throw new AppError(`등급이 달라졌습니다. 저장 등급은 ‘${savedGrade}’, 현재 등급은 ‘${grade}’입니다. 재고를 갱신해 주세요.`);
  }
  if (stock.branch !== "ALADIN_DROPSHIPPING") {
    const marketplace = stock.branch.startsWith("ALADIN_SELLER_");
    const sc = stock.branch.slice(stock.branch.lastIndexOf("_") + 1);
    const links = marketplace
      ? $(".info_list .Litem").filter((_, el) => $(el).text().trim() === "판매자").next(".Ritem").find("a[href]")
      : $(".info_list a[href]");
    const matched = links.toArray().some(el => {
      const href = $(el).attr("href")!;
      if (!URL.canParse(href, origin)) return false;
      const url = new URL(href, origin);
      return url.origin === origin && url.pathname.toLowerCase() === "/shop/usedshop/wshopitem.aspx"
        && url.searchParams.getAll("SC").length === 1 && url.searchParams.get("SC") === sc;
    });
    if (!matched) throw new AppError(`선택한 ${marketplace ? "판매자" : "지점"}의 매물을 확인하지 못했습니다. 재고를 갱신해 주세요.`);
  }
  return code;
}

function accountBasket(html: string) {
  const $ = load(html);
  const state = loginState($);
  if (state === "signed-out") throw expiredCookie();
  if (state !== "signed-in") throw new AppError("알라딘 장바구니의 로그인 상태를 확인하지 못했습니다.");
  return $;
}

function inAccountBasket($: ReturnType<typeof load>, code: string) {
  const item = $(`#basketcover input[type=checkbox][name="chkCart.${code}"]`);
  if (item.closest("#frmOutStock").length) throw new AppError("장바구니에서 품절된 매물로 표시됩니다.");
  return item.length > 0;
}

const yes = (value: unknown) => value === true || value === "true";
const no = (value: unknown) => value === false || value === "false";

export async function addStockToBasket(ownerId: number, selection: CartSelection): Promise<"added" | "exists"> {
  return withRequestGate(path.join(env.dataDir, "aladin-cart.sqlite"), 0, async () => {
    const stock = sqlite.prepare(`SELECT bb.purchaseurl purchaseUrl, bb.price, bb.grade, bb.branch
      FROM branchbook bb JOIN books b ON b.id=bb.book WHERE bb.id=? AND b.owner_id=?`).get(selection.id, ownerId) as Stock | undefined;
    if (!stock || !hasCartDetails(stock) || !selection.offerId || usedOfferId(stock.purchaseUrl) !== selection.offerId ||
        stock.price !== selection.price || normalizedUsedGrade(stock.grade) !== normalizedUsedGrade(selection.grade)) {
      throw new AppError("재고가 변경되었습니다. 페이지를 새로고침해 주세요.");
    }
    if (!hasWorkerCookie(ownerId)) throw new AppError("프로필에 알라딘 쿠키를 먼저 저장해 주세요.");
    const product = new URL("/shop/wproduct.aspx?ItemId=" + selection.offerId, origin);
    // Snapshot the same account before any network I/O, respecting each cookie's path.
    const productCookie = inventoryCookieHeader(ownerId, product);
    const basketCookie = inventoryCookieHeader(ownerId, basket);
    const ajaxCookie = inventoryCookieHeader(ownerId, ajax);
    if (!basketCookie || !ajaxCookie) throw expiredCookie();
    const before = accountBasket(await read(basket, basketCookie));
    const code = readOfferCode(await read(product, productCookie), stock, selection.offerId);
    if (inAccountBasket(before, code)) return "exists";
    const command = new URL(ajax);
    command.search = new URLSearchParams({ method: "standbyrequire", isbn: code }).toString();
    const standby = JSON.parse(await read(command, ajaxCookie, true));
    if (!yes(standby?.Success) || !no(standby.StandbyEnabled)) throw new AppError("알라딘 구매 페이지에서 대기 또는 추가 확인이 필요합니다.");
    command.searchParams.set("method", "basketaddwithexistcheck");
    command.searchParams.set("qty", "1");
    // This request can mutate the remote cart. Never replay it on an ambiguous response.
    let result;
    try {
      result = JSON.parse(await read(command, ajaxCookie, true, () => {
        if (inventoryCookieHeader(ownerId, ajax) !== ajaxCookie || inventoryCookieHeader(ownerId, basket) !== basketCookie) {
          throw new AppError("알라딘 쿠키가 변경되었습니다. 다시 담아 주세요.", "ALADIN_COOKIE_CHANGED");
        }
      }));
    }
    catch (error) {
      if (error instanceof AppError && ["ALADIN_RATE_LIMIT", "ALADIN_COOKIE_INVALID", "ALADIN_COOKIE_CHANGED", "ALADIN_COOKIE_REMOVED", "ALADIN_COOKIE_UNREADABLE"].includes(error.code)) throw error;
      throw new AppError(unknownResult);
    }
    if (yes(result?.LoginRequire)) throw expiredCookie();
    if (yes(result?.Canceled) || yes(result?.StandbyRequire) || !yes(result?.Success) || result?.ConfirmMessage || result?.AlertMessage) {
      throw new AppError("알라딘이 담기를 완료하지 않았습니다. 구매 링크에서 재고와 구매 조건을 확인해 주세요.");
    }
    try {
      if (inAccountBasket(accountBasket(await read(basket, basketCookie)), code)) return yes(result.Exist) ? "exists" : "added";
    } catch { /* The write may have succeeded even when read-back fails. */ }
    throw new AppError(unknownResult);
  }, 4, `${ownerId}:${selection.offerId}`);
}
