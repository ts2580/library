import "server-only";
import { load } from "cheerio";
import { expiredCookie, loginState, loginRejected, loginCheckUrl, verifyCookieLogin } from "@/features/aladin/cookie-auth";
import { readAladinBody } from "@/features/aladin/response";
import { inventoryCookieHeader, workerCookieOwner } from "@/features/aladin/worker-cookie";

import { AppError } from "@/lib/errors";
import { env } from "@/lib/env";
import { aladinRequest, AladinRateLimitError, type AladinRequestGroup } from "@/features/aladin/transport";
export { AladinRateLimitError, inventoryRequestCheck, type AladinRequestGroup } from "@/features/aladin/transport";

export function aladinPageUrl(raw: string): URL {
  const url = new URL(raw, "https://www.aladin.co.kr");
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:" || !["aladin.co.kr", "www.aladin.co.kr"].includes(url.hostname)
    || url.username || url.password || (url.port && url.port !== "443") || url.pathname.toLowerCase().startsWith("/ttb/")) {
    throw new AppError("허용되지 않은 알라딘 페이지 주소입니다.", "ALADIN_INVALID_URL");
  }
  url.hash = "";
  return url;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const catalogPaths = new Set(["/search/wsearchresult.aspx", "/shop/wproduct.aspx", "/shop/usedshop/wuseditemall.aspx"]);
const maxBytes = 4 * 1024 * 1024;

export async function aladinHtml(rawUrl: string, group: AladinRequestGroup = "interactive"): Promise<string> {
  const url = aladinPageUrl(rawUrl);
  const cookieOwner = workerCookieOwner.getStore();
  let html: string;
  let backoff = env.ALADIN_INITIAL_BACKOFF_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      html = await aladinRequest(group, () => {
        const headers: Record<string, string> = { "user-agent": "Bookshelf/4.0", accept: "text/html,application/xhtml+xml" };
        if (cookieOwner !== undefined) {
          if (url.origin !== "https://www.aladin.co.kr" || !catalogPaths.has(url.pathname.toLowerCase())) {
            throw new AppError("허용되지 않은 알라딘 재고 조회 주소입니다.");
          }
          const cookie = inventoryCookieHeader(cookieOwner, url);
          if (!cookie) throw expiredCookie();
          headers.cookie = cookie;
        }
        return fetch(url, {
          cache: "no-store", redirect: cookieOwner === undefined ? "error" : "manual", signal: AbortSignal.timeout(15_000),
          headers
        });
      }, async response => {
        if (cookieOwner !== undefined && loginRejected(response)) {
          await response.body?.cancel();
          throw expiredCookie();
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new AppError(`알라딘 응답 오류(HTTP ${response.status})로 조회하지 못했습니다.`, "ALADIN_HTTP_ERROR", response.status >= 500 ? 503 : 502);
        }
        const type = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (!/text\/html|application\/xhtml\+xml/.test(type)) {
          await response.body?.cancel();
          throw new AppError("알라딘이 정상 HTML 페이지를 반환하지 않았습니다.", "ALADIN_FORMAT_CHANGED", 502);
        }
        return readAladinBody(response, maxBytes);
      }, backoff);
      break;
    } catch (error) {
      if (error instanceof AladinRateLimitError && error.coolingDown) throw error;
      const retryable = error instanceof AladinRateLimitError || error instanceof TypeError
        || error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)
        || error instanceof AppError && error.code === "ALADIN_HTTP_ERROR" && error.status === 503;
      if (!retryable || attempt >= env.ALADIN_MAX_ATTEMPTS) throw error;
      await sleep(backoff);
      backoff = Math.min(env.ALADIN_MAX_BACKOFF_MS, backoff * 2);
    }
  }
  if (cookieOwner !== undefined) {
    const state = loginState(load(html));
    if (state === "signed-out") throw expiredCookie();
    if (state === "unknown") await verifyCookieLogin(inventoryCookieHeader(cookieOwner, loginCheckUrl), group);
  }
  return html;
}
