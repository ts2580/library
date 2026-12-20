import { WorkerStatus } from "@/components/inventory/worker-status";
import { getWorkerStatus } from "@/features/inventory/worker-status";
import Link from "next/link";
import { requireAdmin } from "@/features/auth/authorization";
import { searchOwnedVolumes } from "@/features/books/queries";
import { VolumeSearchResults } from "@/components/books/volume-search-results";
import { Pagination } from "@/components/ui/pagination";
import { getBranchInventory, getStockRefreshProgress, searchInventory } from "@/features/inventory/queries";
import { InventoryResults } from "@/components/inventory/inventory-results";
import { StockRefreshPanel } from "@/components/inventory/stock-refresh-panel";
import { BranchInventoryChart } from "@/components/inventory/branch-inventory-chart";
import { formatWon } from "@/lib/format";

export const metadata = { title: "지점 재고" };
export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string; outOfPrintPage?: string }> }) {
  const user = await requireAdmin();
  const branches = getBranchInventory(user.id);
  const sellers = branches.filter(item => item.branch.startsWith("ALADIN_SELLER_"));
  const stores = branches.filter(item => !item.branch.startsWith("ALADIN_SELLER_"));
  const progress = getStockRefreshProgress(user.id);
  const params = await searchParams;
  const result = searchInventory(user.id, { query: params.q, page: Number(params.page) });
  const editions = searchOwnedVolumes(user.id, { query: result.query, page: Number(params.outOfPrintPage), outOfPrintTargets: true });
  const stockCount = branches.reduce((sum, item) => sum + item.stockCount, 0);
  const totalAmount = branches.reduce((sum, item) => sum + item.totalAmount, 0);
  return (
    <div className="page"><header className="page-header"><div><p className="eyebrow">Used inventory</p><h1 className="page-title">지점 재고</h1><p className="page-subtitle">구매가 필요한 권의 중고 재고입니다. 절판 도서는 판매자 중고도 포함하며, 표시 가격에서 배송비는 제외합니다.</p></div><Link className="button button-secondary" href="/aladin/used">ISBN 단건 조회</Link></header>
      <section className="kpi-grid"><article className="kpi"><div className="kpi-label">{sellers.length ? "지점·판매자" : "지점"}</div><div className="kpi-value">{branches.length}</div></article><article className="kpi"><div className="kpi-label">재고 건수</div><div className="kpi-value">{stockCount.toLocaleString("ko-KR")}</div></article><article className="kpi"><div className="kpi-label">표시 가격 합계</div><div className="kpi-value">{formatWon(totalAmount)}</div></article><article className="kpi"><div className="kpi-label">작업 상태</div><div className="kpi-value kpi-status">{progress.status}</div></article></section>
      <WorkerStatus initial={getWorkerStatus(user.id)}/>
      <StockRefreshPanel initial={progress}/>
      <BranchInventoryChart branches={stores}/>
      {sellers.length > 0 && <details className="details-card">
        <summary>판매자 중고 {sellers.length}명 <span className="muted small">절판 도서</span></summary>
        <div className="details-body"><BranchInventoryChart branches={sellers} marketplace/></div>
      </details>}
      <InventoryResults result={result}>
        {editions.total > 0 && <details className="details-card" id="out-of-print" open={Boolean(params.outOfPrintPage || (result.query && !result.total))}>
          <summary>절판 도서 {editions.total}권 <span className="muted small">중고 재고 없는 권 포함</span></summary>
          <div className="details-body stack-md">
            <VolumeSearchResults items={editions.items} showPrice={false}/>
            {editions.totalPages > 1 && <Pagination page={editions.page} totalPages={editions.totalPages} label="절판 도서 페이지"
              href={page => `/inventory?${new URLSearchParams({ q: result.query, page: String(result.page), outOfPrintPage: String(page) })}#out-of-print`}/>}
          </div>
        </details>}
      </InventoryResults>
    </div>
  );
}
