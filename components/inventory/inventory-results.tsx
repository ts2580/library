import { EditionStatusBadge } from "@/components/books/out-of-print-badge";
import { SearchForm } from "@/components/ui/search-form";
import { Pagination } from "@/components/ui/pagination";
import { BookDetailLink } from "@/components/books/book-detail-link";
import { CoverImage } from "@/components/ui/cover-image";
import { OfferActions } from "./offer-actions";
import { formatWon } from "@/lib/format";
import { normalizedUsedGrade } from "@/features/aladin/grade";
import type { searchInventory } from "@/features/inventory/queries";

export function InventoryResults({ result, branch, outOfPrintPage, children }: {
  result: ReturnType<typeof searchInventory>; branch?: string; outOfPrintPage?: number; children?: React.ReactNode;
}) {
  const base = branch ? `/inventory/branches/${encodeURIComponent(branch)}` : "/inventory";
  function href(page: number) {
    const params = new URLSearchParams({ page: String(page) });
    if (result.query) params.set("q", result.query);
    if (outOfPrintPage) params.set("outOfPrintPage", String(outOfPrintPage));
    return `${base}?${params}`;
  }
  return <section className="stack-md" aria-label="재고 검색">
    <SearchForm className="search-form" action={base}>
      <div className="field"><label htmlFor="inventory-query">제목·ISBN·지점 검색</label>
        <input className="input" id="inventory-query" name="q" placeholder={branch ? undefined : "판매자명으로도 검색할 수 있습니다"} maxLength={200} defaultValue={result.query}/></div>
      <button className="button" type="submit">재고 검색</button>
    </SearchForm>
    {children}
    <p className="muted small">{result.total.toLocaleString("ko-KR")}건 · {result.page}/{result.totalPages}페이지</p>
    <div className="stock-list">{result.items.map((item) => {
      const grade = item.grade && normalizedUsedGrade(item.grade);
      return <article className="stock-card" key={item.id}>
      <div className="stock-cover"><CoverImage cover={item.cover} alt={item.volumeName ?? item.bookName ?? "책"}/></div>
      <div className="stack-xs"><BookDetailLink className="volume-title-link" bookId={item.bookId}>{item.volumeName ?? item.bookName ?? "제목 없음"}</BookDetailLink>
        <p className="muted small">{item.branchName} · {item.volumeNumber != null && `${item.volumeNumber}권 · `}{item.isbn13 ?? "ISBN 미상"}</p>
        <p className="muted small">{item.lastLookupStatus === "FAILED" ? "최근 조회 실패" : "저장된 조회 결과"}{item.checkedAt ? ` · ${item.checkedAt} UTC` : " · 확인 시각 미상"}</p>
        <div className="button-row"><EditionStatusBadge outOfPrint={item.outOfPrint} soldOut={item.soldOut}/>{grade && <span className="chip">{grade}</span>}<strong>{item.price ? formatWon(item.price) : "가격 미상"}</strong></div>
        {item.offers.length > 1 && <span className="small muted">매물 {item.offers.length}건 · 최저가 기준</span>}
      </div><div className="button-row">
        <OfferActions offers={item.offers} action="purchase"/><OfferActions offers={item.offers} action="cart"/>
      </div>
    </article>; })}</div>
    {!result.items.length && <p className="empty">검색 조건에 맞는 중고 재고가 없습니다.</p>}
    <Pagination page={result.page} totalPages={result.totalPages} href={href} label="재고 페이지"/>
  </section>;
}
