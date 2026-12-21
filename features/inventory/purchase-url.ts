import { normalizeHttpUrl } from "@/lib/urls";

function stockLink(value: string | null): string | null {
  const absolute = normalizeHttpUrl(value);
  if (absolute) return absolute;
  const relative = value?.trim();
  if (!relative?.startsWith("/")) return null;
  try {
    const url = new URL(relative, "https://www.aladin.co.kr");
    if (!["aladin.co.kr", "www.aladin.co.kr"].includes(url.hostname)) return null;
    return normalizeHttpUrl(url.href);
  } catch { return null; }
}

export function stockPurchaseUrl(stock: { purchaseUrl: string | null; bookLink: string | null }): string | null {
  return stockLink(stock.purchaseUrl) ?? stockLink(stock.bookLink);
}

export function usedOfferId(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, "https://www.aladin.co.kr");
    if (url.origin !== "https://www.aladin.co.kr" || url.username || url.password || url.pathname.toLowerCase() !== "/shop/wproduct.aspx") return null;
    const id = url.searchParams.get("ItemId");
    return id && /^\d+$/.test(id) ? id : null;
  } catch { return null; }
}

type CartDetails = { branch: string | null; grade: string | null; price: string | null };

export function hasCartDetails(stock: CartDetails): stock is { branch: string; grade: string; price: string } {
  return Boolean(stock.grade?.trim() && stock.price?.trim() && stock.branch &&
    (stock.branch === "ALADIN_DROPSHIPPING" || /^ALADIN_(?:STORE|SELLER)_\d+$/.test(stock.branch)));
}
