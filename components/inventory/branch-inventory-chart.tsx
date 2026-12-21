"use client";

import { useState } from "react";
import Link from "next/link";
import type { BranchInventoryItem } from "@/features/inventory/types";
import { formatWon } from "@/lib/format";
import styles from "./branch-inventory-chart.module.css";

export function BranchInventoryChart({ stores, sellers }: { stores: BranchInventoryItem[]; sellers: BranchInventoryItem[] }) {
  const [selected, setSelected] = useState<"stores" | "sellers">("stores");
  const tabs = [
    { id: "stores", name: "알라딘 지점", count: stores.length },
    { id: "sellers", name: "판매자 중고", count: sellers.length }
  ] as const;
  const marketplace = selected === "sellers";
  const label = marketplace ? "판매자" : "지점";
  const branches = marketplace ? sellers : stores;
  const maximum = branches.reduce((max, branch) => Math.max(max, branch.totalAmount), 0);

  return (
    <section className="panel stack-md" aria-labelledby="branch-chart-title">
      <div className={`section-heading ${styles.header}`}>
        <div><p className="eyebrow">Branch comparison</p><h2 id="branch-chart-title">{label}별 재고 금액 비교</h2></div>
        <div className={styles.tabs} role="tablist" aria-label="재고 비교 대상">
          {tabs.map(tab => (
            <button type="button" key={tab.id} id={`chart-tab-${tab.id}`} role="tab"
              aria-selected={selected === tab.id} aria-controls="branch-chart-panel" tabIndex={selected === tab.id ? 0 : -1}
              onClick={() => setSelected(tab.id)}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "stores" : event.key === "End" ? "sellers"
                  : tab.id === "stores" ? "sellers" : "stores";
                setSelected(next);
                document.getElementById(`chart-tab-${next}`)?.focus();
              }}>
              {tab.name}<span aria-hidden="true">{tab.count}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="stack-md" role="tabpanel" id="branch-chart-panel" aria-labelledby={`chart-tab-${selected}`} tabIndex={0}>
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
        ) : <div className="empty">비교할 {label} 재고가 없습니다.</div>}
      </div>
    </section>
  );
}
