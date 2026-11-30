"use client";

import { useEffect, useState } from "react";
import type { WorkerStatusSnapshot } from "@/features/inventory/types";

export function WorkerStatus({ initial }: { initial: WorkerStatusSnapshot }) {
  const [status, setStatus] = useState<typeof initial | null>(initial);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch("/api/stock-refresh/worker", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
        });
        if (!response.ok) throw new Error();
        const next = await response.json();
        if (!controller.signal.aborted) setStatus(next);
      } catch { if (!controller.signal.aborted) setStatus(null); }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 15000);
    }
    timer = setTimeout(refresh, 15000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  return <p className="muted small" aria-label="워커 상태">{status ? <>
    워커 {status.online ? "동작 중" : "응답 없음"} · 마지막 신호 {status.lastSeen ? status.lastSeen + " UTC" : "없음"}
    {" · "}{status.waitingSeconds === null ? "내 대기 작업 없음" : `내 작업 최장 대기 ${status.waitingSeconds}초`}
  </> : "워커 상태 조회 실패"}</p>;
}
