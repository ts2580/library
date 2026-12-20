import Link from "next/link";
import type { BranchInventoryItem } from "@/features/inventory/types";
import { formatWon } from "@/lib/format";
import styles from "./branch-inventory-chart.module.css";

export function BranchInventoryChart({ branches, marketplace = false }: { branches: BranchInventoryItem[]; marketplace?: boolean }) {
  const label = marketplace ? "판매자" : "지점";
  const heading = marketplace ? "seller-chart-title" : "branch-chart-title";
  const maximum = branches.reduce((max, branch) => Math.max(max, branch.totalAmount), 0);

  return (
    <section className="panel stack-md" aria-labelledby={heading}>
      <div className="section-heading">
        <div><p className="eyebrow">{marketplace ? "Seller comparison" : "Branch comparison"}</p><h2 id={heading}>{label}별 재고 금액 비교</h2></div>
      </div>
      <p className="muted small">{label}별로 각 권의 최저가를 합산합니다. 이름을 누르면 상세 재고를 볼 수 있습니다.</p>
      {branches.length ? (
        <div>
          <ol className={styles.list} aria-label={`${label}별 재고 금액 순위`}>
            {branches.map(branch => (
              <li key={branch.branch}>
                <Link className={styles.row} href={`/inventory/branches/${encodeURIComponent(branch.branch)}`}>
                  <span className={styles.name}>{branch.branchName}<small className={styles.count}>재고 {branch.stockCount}건 · 가격 확인 {branch.pricedCount}건</small></span>
                  <span className={styles.track} aria-hidden="true">
                    <span className={styles.bar} data-testid="branch-inventory-bar" style={{ width: `${maximum > 0 ? branch.totalAmount / maximum * 100 : 0}%` }}/>
                  </span>
                  <span className={styles.amount}>{branch.pricedCount ? formatWon(branch.totalAmount) : "가격 미확인"}</span>
                </Link>
              </li>
            ))}
          </ol>
          {maximum > 0 && <div className={styles.axis} aria-hidden="true"><div className={styles.scale}><span>0원</span><span>{formatWon(maximum)}</span></div></div>}
        </div>
      ) : <div className="empty">비교할 지점 재고가 없습니다.</div>}
    </section>
  );
}
