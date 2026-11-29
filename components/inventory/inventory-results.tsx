import { SearchForm } from "@/components/ui/search-form";
import { Pagination } from "@/components/ui/pagination";
import { BookDetailLink } from "@/components/books/book-detail-link";
import { CoverImage } from "@/components/ui/cover-image";
import { ExternalLink } from "@/components/ui/external-link";
import { formatWon } from "@/lib/format";
import { normalizedUsedGrade } from "@/features/aladin/grade";
import { CartButton } from "@/components/inventory/cart-button";
import { hasCartDetails, stockPurchaseUrl, usedOfferId } from "@/features/inventory/purchase-url";
import type { searchInventory } from "@/features/inventory/queries";

export function InventoryResults({ result, branch }: { result: ReturnType<typeof searchInventory>; branch?: string }) {
  const base = branch ? `/inventory/branches/${encodeURIComponent(branch)}` : "/inventory";
  function href(page: number) {
    const params = new URLSearchParams({ page: String(page) });
    if (result.query) params.set("q", result.query);
    return `${base}?${params}`;
  }
  return <section className="stack-md" aria-label="재고 검색">
    <SearchForm className="search-form" action={base}>
      <div className="field"><label htmlFor="inventory-query">제목·ISBN·지점 검색</label>
        <input className="input" id="inventory-query" name="q" maxLength={200} defaultValue={result.query}/></div>
      <button className="button" type="submit">재고 검색</button>
    </SearchForm>
    <p className="muted small">{result.total.toLocaleString("ko-KR")}건 · {result.page}/{result.totalPages}페이지</p>
    <div className="stock-list">{result.items.map((item) => {
      const grade = item.grade && normalizedUsedGrade(item.grade);
      const offerId = usedOfferId(item.purchaseUrl);
      return <article className="stock-card" key={item.id}>
      <div className="stock-cover"><CoverImage cover={item.cover} alt={item.volumeName ?? item.bookName ?? "책"}/></div>
      <div className="stack-xs"><BookDetailLink className="volume-title-link" bookId={item.bookId}>{item.volumeName ?? item.bookName ?? "제목 없음"}</BookDetailLink>
        <p className="muted small">{item.branchName} · {item.isbn13 ?? "ISBN 미상"}</p>
        <p className="muted small">{item.lastLookupStatus === "FAILED" ? "최근 조회 실패" : "저장된 조회 결과"}{item.checkedAt ? ` · ${item.checkedAt} UTC` : " · 확인 시각 미상"}</p>
        <div className="button-row">{grade && <span className="chip">{grade}</span>}<strong>{item.price ? formatWon(item.price) : "가격 미상"}</strong></div>
      </div><div className="button-row">{stockPurchaseUrl(item)
        ? <ExternalLink className="button button-secondary button-small" href={stockPurchaseUrl(item)}>구매</ExternalLink>
        : <span className="muted small">구매 링크 없음</span>}
        {offerId && hasCartDetails(item) && grade && <CartButton key={`${offerId}:${item.price}:${grade}`} selection={{ id: item.id, offerId, price: item.price, grade }}/>}</div>
    </article>; })}</div>
    {!result.items.length && <p className="empty">검색 결과가 없습니다.</p>}
    <Pagination page={result.page} totalPages={result.totalPages} href={href} label="재고 페이지"/>
  </section>;
}
