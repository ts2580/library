import "server-only";
import type { WorkerStatusSnapshot } from "./types";
import { sqlite } from "@/db";

export function recordWorkerHeartbeat(running: boolean) {
  sqlite.prepare(`INSERT INTO worker_heartbeat(id,seen_at,running) VALUES(1,CURRENT_TIMESTAMP,?)
    ON CONFLICT(id) DO UPDATE SET seen_at=excluded.seen_at,running=excluded.running`).run(Number(running));
}

export function getWorkerStatus(ownerId: number): WorkerStatusSnapshot {
  const heartbeat = sqlite.prepare(`SELECT seen_at AS lastSeen,
    running AND unixepoch('now')-unixepoch(seen_at)<=45 AS online FROM worker_heartbeat WHERE id=1`)
    .get() as { lastSeen: string; online: number } | undefined;
  const waiting = sqlite.prepare(`SELECT MAX(0,unixepoch('now')-unixepoch(MIN(since))) AS seconds FROM (
    SELECT updated_at AS since FROM stock_refresh_job WHERE status='QUEUED' AND requested_by=?
    UNION ALL SELECT updated_at FROM backup_upload_job WHERE status='QUEUED' AND owner_id=?
    UNION ALL SELECT updated_at FROM metadata_enrichment_job WHERE status='QUEUED' AND owner_id=?
  )`).get(ownerId, ownerId, ownerId) as { seconds: number | null };
  return { online: Boolean(heartbeat?.online), lastSeen: heartbeat?.lastSeen ?? null, waitingSeconds: waiting.seconds };
}
