import "server-only";
import { load, type CheerioAPI } from "cheerio";
import { AppError } from "@/lib/errors";
import { readAladinBody } from "@/features/aladin/response";

import { aladinRequest, type AladinRequestGroup } from "@/features/aladin/transport";

export const aladinOrigin = "https://www.aladin.co.kr";
export const loginCheckUrl = new URL("/cs_center/wcs_faq_list.aspx", aladinOrigin);
export const expiredCookie = () => new AppError("알라딘 로그인 쿠키가 만료되었거나 유효하지 않습니다. 프로필에서 새 쿠키를 저장해 주세요.", "ALADIN_COOKIE_INVALID", 422);
const unavailable = () => new AppError("알라딘 로그인 상태를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.", "ALADIN_LOGIN_UNAVAILABLE", 503);

export function loginState($: CheerioAPI) {
  const links = $("#headerTop_util a[href]").toArray();
  for (const el of links) {
    const href = $(el).attr("href")!;
    if ($(el).text().trim() === "로그아웃" && URL.canParse(href, aladinOrigin) &&
        new URL(href, aladinOrigin).href === aladinOrigin + "/login/wlogout.aspx") return "signed-in";
  }
  return links.some(el => $(el).text().trim() === "로그인") ? "signed-out" : "unknown";
}

export function loginRejected(response: Response) {
  if (response.status === 401) return true;
  if (response.status < 300 || response.status >= 400) return false;
  const target = response.headers.get("location");
  if (!target || !URL.canParse(target, aladinOrigin)) return false;
  const url = new URL(target, aladinOrigin);
  return url.origin === aladinOrigin && url.pathname.toLowerCase().startsWith("/login/wlogin");
}

export async function verifyCookieLogin(cookie: string, group: AladinRequestGroup = "interactive") {
  if (!cookie) throw expiredCookie();
  const state = await aladinRequest(group, async () => {
    try {
      return await fetch(loginCheckUrl, { cache: "no-store", redirect: "manual",
        headers: { cookie, accept: "text/html" }, signal: AbortSignal.timeout(10000) });
    } catch { throw unavailable(); }
  }, async response => {
    if (!response.ok) {
      await response.body?.cancel();
      if (loginRejected(response)) throw expiredCookie();
      throw unavailable();
    }
    try { return loginState(load(await readAladinBody(response, 2 * 1024 * 1024))); }
    catch { throw unavailable(); }
  });
  if (state === "signed-out") throw expiredCookie();
  if (state !== "signed-in") throw unavailable();
}
