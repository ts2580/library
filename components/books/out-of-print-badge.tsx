type StatusFlag = boolean | number | null | undefined;

export function EditionStatusBadge({ outOfPrint, soldOut }: { outOfPrint: StatusFlag; soldOut: StatusFlag }) {
  if (!outOfPrint && !soldOut) return null;
  const label = outOfPrint ? "절판" : "품절";
  return <span className={`status-badge ${outOfPrint ? "status-out-of-print" : "status-sold-out"}`}
    title={`알라딘에서 이 판본의 새 책이 ${label} 상태입니다.`}>{label}</span>;
}
