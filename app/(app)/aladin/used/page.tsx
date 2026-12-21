import { EditionStatusBadge } from "@/components/books/out-of-print-badge";
import { SearchForm } from "@/components/ui/search-form";
import Link from "next/link";
import { requireUser } from "@/features/auth/authorization";
import { lookupUsedStocks } from "@/features/aladin/service";
import { formatWon } from "@/lib/format";
import { errorMessage } from "@/lib/errors";
import { ErrorReporter } from "@/components/ui/error-dialog";
import type { AladinBranchStock, StockLookupResult } from "@/features/aladin/types";
import { ExternalLink } from "@/components/ui/external-link";

export const metadata = { title: "중고 재고 단건 조회" };
export default async function UsedSearchPage({ searchParams }: { searchParams: Promise<{ isbn?: string; isbn13?: string; type?: string }> }) {
  const user = await requireUser();
  const query = await searchParams;
  const isbn = (query.isbn ?? query.isbn13)?.trim() ?? "";
  let result: StockLookupResult | null = null;
  if (isbn) {
    try { result = await lookupUsedStocks(isbn, query.type, "interactive", undefined, user.id); }
    catch (error) { result = { successful: false, stocks: [], errorMessage: errorMessage(error, "재고 조회에 실패했습니다.") }; }
  }
  const prices = result?.stocks.map((stock) => stock.price?.replaceAll(",", "")).filter((value): value is string => Boolean(value && /^\d+$/.test(value))).map(Number) ?? [];
  const minimum = prices.length ? Math.min(...prices) : null;
  const branches = new Map<string, AladinBranchStock[]>();
  for (const offer of result?.stocks ?? []) {
    const group = branches.get(offer.branch);
    if (group) group.push(offer);
    else branches.set(offer.branch, [offer]);
  }
  const sellerCount = Array.from(branches.keys()).filter(branch => branch.startsWith("ALADIN_SELLER_")).length;
  const sourceCounts = [branches.size > sellerCount || !sellerCount ? `${branches.size - sellerCount}개 지점` : null,
    sellerCount ? `판매자 ${sellerCount}명` : null].filter(Boolean).join(" · ");
  return <div className="page">
    <header className="page-header"><div><p className="eyebrow">Used stock lookup</p><h1 className="page-title">ISBN 재고 조회</h1><p className="page-subtitle">알라딘 직배송과 이 광활한 우주점을 조회합니다. 절판·품절 도서는 판매자 중고도 포함합니다. 일시품절은 제외합니다.</p></div><Link className="button button-outline" href="/aladin/search">알라딘 검색</Link></header>
    <section className="panel panel-soft"><SearchForm className="search-form" action="/aladin/used">
      <div className="field"><label htmlFor="isbn">ISBN10 또는 ISBN13</label><input className="input" id="isbn" name="isbn" pattern="([0-9]{13}|[0-9]{9}[0-9Xx])" defaultValue={isbn} required/></div>
      <div className="field"><label htmlFor="used-source">재고 종류</label><select className="select" id="used-source" name="type" defaultValue={query.type ?? "all"}>
        <option value="all">전체 중고 재고</option><option value="dropshipping">알라딘 직배송</option><option value="offstore">이 광활한 우주점(매장)</option><option value="seller">판매자 중고(절판·품절)</option>
      </select></div><button className="button" type="submit">조회</button>
    </SearchForm></section>
    {result && (!result.successful ? <div className="flash flash-error" role="alert">{result.errorMessage}<ErrorReporter message={result.errorMessage} code="ALADIN_LOOKUP_FAILED" source="aladin-used"/></div> : <>
      {result.partial && <p className="flash flash-error" role="status">{result.warning}</p>}
      <section className="stack-md"><div className="section-heading"><div className="button-row"><h2>{result.partial ? "부분 확인 결과" : "조회 결과"}</h2><EditionStatusBadge outOfPrint={result.outOfPrint} soldOut={result.soldOut}/></div><span className="chip">{sourceCounts} · 판매 상품 {result.stocks.length}건 · 최저 {minimum == null ? "가격 미상" : formatWon(minimum)}</span></div>
        {result.stocks.length ? <div className="inventory-grid">{Array.from(branches, ([branch, offers]) => <article className="branch-card stack-md" key={branch}>
          <div className="section-heading"><h3>{offers[0]!.branchName}</h3><span className="chip">{offers.length}건</span></div>
          {offers.map((stock, index) => <div className="stack-sm" key={stock.purchaseLink ?? index}>
            <p>{stock.grade} · {stock.price ? formatWon(stock.price) : "가격 미상"}</p>
            <p className="muted small">{stock.title}</p>
            <div className="button-row"><ExternalLink className="button button-secondary button-small" href={stock.purchaseLink}>{stock.verified === false ? "지점 목록" : "구매 링크"}</ExternalLink><ExternalLink className="button button-outline button-small" href={stock.bookLink}>상품 링크</ExternalLink></div>
          </div>)}
        </article>)}</div> : <div className="empty">{query.type === "seller" && !result.outOfPrint && !result.soldOut
          ? "절판·품절로 확인된 도서만 판매자 중고를 조회합니다. 일시품절은 제외합니다." : "현재 확인되는 중고 재고가 없습니다."}</div>}
      </section>
      <p className="muted small">표시 가격은 배송비를 제외한 상품 가격입니다. 판매자별 배송비는 구매 링크에서 확인하세요.</p>
    </>)}
  </div>;
}
