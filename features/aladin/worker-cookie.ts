import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sqlite } from "@/db";
import { aladinOrigin, expiredCookie, loginCheckUrl, verifyCookieLogin } from "@/features/aladin/cookie-auth";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

export const workerCookieOwner = new AsyncLocalStorage<number>();
type Cookie = { pair: string; path: string; expires: number };
const invalid = () => new AppError("알라딘 Cookie 헤더 값 또는 cookies.txt 내용을 확인해 주세요.", "INVALID_ALADIN_COOKIE");
const pairPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+=("?)[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*\1$/;

function parseInput(input: string): Cookie[] {
  if (Buffer.byteLength(input) > 32768) throw invalid();
  const value = input.trim();
  if (!input.includes("\t") && !value.startsWith("# Netscape")) {
    const pairs = value.replace(/^Cookie:[ ]*/i, "").split(/; */);
    if (/[\r\n]/.test(value) || !pairs.every(pair => pairPattern.test(pair))) throw invalid();
    return pairs.map(pair => ({ pair, path: "/", expires: 0 }));
  }
  const cookies: Cookie[] = [];
  let hasExpiredCookie = false;
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim() || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
    const fields = line.replace(/^#HttpOnly_/, "").split("\t");
    const [domain, subdomains, cookiePath, , expiry, name, content] = fields;
    if (fields.length !== 7 || !/^\d+$/.test(expiry!) || !cookiePath?.startsWith("/")) throw invalid();
    const host = domain!.replace(/^\./, "").toLowerCase();
    if (host !== "www.aladin.co.kr" && !(host === "aladin.co.kr" && subdomains === "TRUE")) continue;
    const expires = Number(expiry);
    if (expires && expires <= Date.now() / 1000) {
      hasExpiredCookie = true;
      continue;
    }
    const pair = name + "=" + content;
    if (!pairPattern.test(pair)) throw invalid();
    cookies.push({ pair, path: cookiePath, expires });
  }
  if (!cookies.length) throw hasExpiredCookie ? expiredCookie() : invalid();
  return cookies.sort((a, b) => b.path.length - a.path.length);
}

// Publish a complete, owner-readable key atomically on the shared web/worker volume.
function cookieKey(create: boolean) {
  const keyFile = path.join(env.dataDir, ".aladin-worker-cookie.key");
  try { return readFileSync(keyFile); }
  catch (error) { if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const temp = keyFile + "." + randomUUID();
  writeFileSync(temp, randomBytes(32), { mode: 0o600, flag: "wx" });
  try { linkSync(temp, keyFile); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  finally { unlinkSync(temp); }
  return readFileSync(keyFile);
}

export function hasWorkerCookie(ownerId: number) {
  return Boolean(sqlite.prepare("SELECT 1 FROM aladin_worker_cookie WHERE owner_id=?").get(ownerId));
}

export async function saveWorkerCookie(ownerId: number, input: string) {
  const cookies = parseInput(input);
  const previous = sqlite.prepare("SELECT sealed FROM aladin_worker_cookie WHERE owner_id=?").get(ownerId) as { sealed: Buffer } | undefined;
  await verifyCookieLogin(headerFor(cookies, loginCheckUrl));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cookieKey(true), iv);
  cipher.setAAD(Buffer.from(String(ownerId)));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(cookies), "utf8"), cipher.final()]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  // A slower login check must not undo a replacement or deletion from another tab.
  const written = previous
    ? sqlite.prepare("UPDATE aladin_worker_cookie SET sealed=? WHERE owner_id=? AND sealed=?").run(sealed, ownerId, previous.sealed)
    : sqlite.prepare("INSERT INTO aladin_worker_cookie(owner_id,sealed) VALUES(?,?) ON CONFLICT(owner_id) DO NOTHING").run(ownerId, sealed);
  if (!written.changes) throw new AppError("다른 요청에서 쿠키가 변경되었습니다. 프로필을 새로고침해 주세요.");
}

export function deleteWorkerCookie(ownerId: number) {
  sqlite.prepare("DELETE FROM aladin_worker_cookie WHERE owner_id=?").run(ownerId);
}

export function inventoryCookieHeader(ownerId: number, url: URL) {
  const row = sqlite.prepare("SELECT sealed FROM aladin_worker_cookie WHERE owner_id=?").get(ownerId) as { sealed: Buffer } | undefined;
  if (!row) throw new AppError("프로필에서 워커 쿠키가 삭제되었습니다.", "ALADIN_COOKIE_REMOVED");
  let cookies: Cookie[];
  try {
    const decipher = createDecipheriv("aes-256-gcm", cookieKey(false), row.sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(String(ownerId)));
    decipher.setAuthTag(row.sealed.subarray(12, 28));
    cookies = JSON.parse(Buffer.concat([decipher.update(row.sealed.subarray(28)), decipher.final()]).toString("utf8"));
  } catch {
    throw new AppError("알라딘 워커 쿠키를 읽지 못했습니다. 프로필에서 다시 저장해 주세요.", "ALADIN_COOKIE_UNREADABLE");
  }
  return headerFor(cookies, url);
}

function headerFor(cookies: Cookie[], url: URL) {
  if (url.origin !== aladinOrigin) throw new AppError("허용되지 않은 알라딘 쿠키 요청입니다.");
  return cookies.filter(cookie => (!cookie.expires || cookie.expires > Date.now() / 1000) &&
    (url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : cookie.path + "/")))
    .map(cookie => cookie.pair).join("; ");
}
