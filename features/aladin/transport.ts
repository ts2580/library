import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { withRequestGate } from "@/features/aladin/request-gate";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

export class AladinRateLimitError extends AppError {
  constructor(message = "알라딘 요청 제한(429)으로 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.", readonly coolingDown = false) {
    super(message, "ALADIN_RATE_LIMIT", 429);
    this.name = "AladinRateLimitError";
  }
}

export type AladinRequestGroup = "interactive" | "inventory";
export const inventoryRequestCheck = new AsyncLocalStorage<() => void>();

export async function aladinRequest<T>(group: AladinRequestGroup, send: () => Promise<Response>,
  read: (response: Response) => Promise<T>, backoff = env.ALADIN_INITIAL_BACKOFF_MS): Promise<T> {
  const inventory = group === "inventory";
  const gate = path.join(env.dataDir, inventory ? "aladin-inventory.sqlite" : "aladin-requests.sqlite");
  try {
    return await withRequestGate(gate, env.ALADIN_PAGE_INTERVAL_MS, async cooldown => {
      if (inventory) inventoryRequestCheck.getStore()?.();
      const response = await send();
      if (response.status === 429) {
        const retry = response.headers.get("retry-after");
        const ms = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : backoff;
        await cooldown(Number.isFinite(ms) ? Math.max(backoff, ms) : backoff);
        await response.body?.cancel();
        throw new AladinRateLimitError();
      }
      return read(response);
    }, inventory ? 8 : 2);
  } catch (error) {
    if (error instanceof Error && error.message === "ALADIN_COOLDOWN") throw new AladinRateLimitError(undefined, true);
    throw error;
  }
}
