import { WorkerStatus } from "@/components/inventory/worker-status";
import { getWorkerStatus } from "@/features/inventory/worker-status";
import Link from "next/link";
import { requireAdmin } from "@/features/auth/authorization";
import { getBranchInventory, getStockRefreshProgress, searchInventory } from "@/features/inventory/queries";
import { InventoryResults } from "@/components/inventory/inventory-results";
import { StockRefreshPanel } from "@/components/inventory/stock-refresh-panel";
import { BranchInventoryChart } from "@/components/inventory/branch-inventory-chart";
import { formatWon } from "@/lib/format";

export const metadata = { title: "지점 재고" };
export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const user = await requireAdmin();
  const branches = getBranchInventory(user.id);
  const progress = getStockRefreshProgress(user.id);
  const params = await searchParams;
  const result = searchInventory(user.id, { query: params.q, page: Number(params.page) });
  const stockCount = branches.reduce((sum, item) => sum + item.stockCount, 0);
  const totalAmount = branches.reduce((sum, item) => sum + item.totalAmount, 0);
  return (
    <div className="page"><header className="page-header"><div><p className="eyebrow">Used inventory</p><h1 className="page-title">지점 재고</h1><p className="page-subtitle">현재 계정의 구매 필요 권에 대한 알라딘 중고 재고입니다.</p></div><Link className="button button-secondary" href="/aladin/used">ISBN 단건 조회</Link></header>
      <section className="kpi-grid"><article className="kpi"><div className="kpi-label">지점</div><div className="kpi-value">{branches.length}</div></article><article className="kpi"><div className="kpi-label">재고 건수</div><div className="kpi-value">{stockCount.toLocaleString("ko-KR")}</div></article><article className="kpi"><div className="kpi-label">표시 가격 합계</div><div className="kpi-value">{formatWon(totalAmount)}</div></article><article className="kpi"><div className="kpi-label">작업 상태</div><div className="kpi-value kpi-status">{progress.status}</div></article></section>
      <WorkerStatus initial={getWorkerStatus(user.id)}/>
      <StockRefreshPanel initial={progress}/>
      <BranchInventoryChart branches={branches}/>
      <InventoryResults result={result}/>
    </div>
  );
}
