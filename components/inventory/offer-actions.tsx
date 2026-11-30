import { VolumeDetailDialog } from "@/components/books/volume-detail-dialog";
import { ExternalLink } from "@/components/ui/external-link";
import { CartButton } from "@/components/inventory/cart-button";
import { normalizedUsedGrade } from "@/features/aladin/grade";
import { hasCartDetails, stockPurchaseUrl, usedOfferId } from "@/features/inventory/purchase-url";
import type { StockOffer } from "@/features/inventory/types";
import { formatWon } from "@/lib/format";

export function OfferActions({ offers, action }: { offers: StockOffer[]; action: "purchase" | "cart" }) {
  const purchase = action === "purchase";
  const label = purchase ? "구매" : "장바구니 담기";
  const choices = offers.flatMap(offer => {
    const href = stockPurchaseUrl(offer);
    const offerId = usedOfferId(offer.purchaseUrl);
    const grade = normalizedUsedGrade(offer.grade ?? "");
    const control = purchase
      ? href && <ExternalLink className="button button-secondary button-small" href={href}>{label}</ExternalLink>
      : offerId && hasCartDetails(offer) && <CartButton key={JSON.stringify([offer.id, offerId, offer.price, grade])} selection={{ id: offer.id, offerId, price: offer.price, grade }}/>;
    return control ? [{ offer, grade, offerId, control }] : [];
  });
  if (!choices.length) return purchase ? <span className="muted small">구매 링크 없음</span> : null;
  if (offers.length === 1) return choices[0]!.control;
  return <VolumeDetailDialog title="매물 선택" triggerLabel={label}>
    {choices.map(({ offer, grade, offerId, control }) => <div key={offer.id} className="button-row">
      <span className="chip">{grade || "등급 미상"}</span>
      <strong>{offer.price ? formatWon(offer.price) : "가격 미상"}</strong>
      <span className="muted small">매물 {offerId ?? offer.id}</span>{control}
    </div>)}
  </VolumeDetailDialog>;
}
