import "server-only";
import { AppError } from "@/lib/errors";

export async function readAladinBody(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new AppError("알라딘 응답이 비어 있습니다.", "ALADIN_FORMAT_CHANGED", 502);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new AppError("알라딘 응답 크기 제한을 초과했습니다.", "ALADIN_FORMAT_CHANGED", 502);
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}
