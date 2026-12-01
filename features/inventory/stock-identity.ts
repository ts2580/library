import { createHash } from "node:crypto";
import type { AladinBranchStock } from "@/features/aladin/types";
import { usedOfferId } from "./purchase-url";
import { normalizedUsedGrade } from "@/features/aladin/grade";

function normalizedBranch(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

export function stockIdentity(volumeId: number, stock: AladinBranchStock): string {
  const itemId = usedOfferId(stock.purchaseLink);
  const offer = itemId ?? [stock.purchaseLink, normalizedUsedGrade(stock.grade ?? "")];
  return createHash("sha256").update(JSON.stringify([volumeId, normalizedBranch(stock.branch), offer])).digest("hex");
}

function price(value: string | null): number | null {
  const normalized = value?.replaceAll(",", "").trim() ?? "";
  if (!/^\d+$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isSafeInteger(amount) ? amount : null;
}

/** Duplicate listings can repeat an offer. Summary-only links distinguish grades. */
export function uniqueStocks(volumeId: number, stocks: AladinBranchStock[]): AladinBranchStock[] {
  const selected = new Map<string, AladinBranchStock>();
  for (const stock of stocks) {
    const key = stockIdentity(volumeId, stock);
    const previous = selected.get(key);
    const amount = price(stock.price);
    const previousAmount = previous && price(previous.price);
    if (!previous || (amount != null && (previousAmount == null || amount < previousAmount))) {
      selected.set(key, stock);
    }
  }
  return [...selected.values()];
}
