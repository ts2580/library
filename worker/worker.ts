import { setTimeout as sleep } from "node:timers/promises";
import "@/db";
import { env } from "@/lib/env";
import { acquireWorkerLock } from "./singleton";
import { refreshDueCookieHomes } from "@/features/aladin/worker-cookie";
import { logger } from "@/lib/logger";
import { purgeExpiredSessions } from "@/features/auth/session";
import { processNextCoverArchiveJob, recoverInterruptedCoverArchiveJobs, recoverStaleCoverAssemblies } from "@/features/backup/archive";
import { processNextStockRefreshJob, recoverInterruptedStockJob } from "@/features/inventory/service";
import { processNextMetadataEnrichmentJob } from "@/features/books/enrichment-job";

const shutdown = new AbortController();
process.on("SIGINT", () => shutdown.abort());
process.on("SIGTERM", () => shutdown.abort());

async function refreshCookieHomes(signal: AbortSignal) {
  while (!signal.aborted) {
    try { await refreshDueCookieHomes(signal); }
    catch { logger.error("Aladin homepage refresh scheduling failed"); }
    await sleep(60_000, undefined, { signal }).catch(() => {});
  }
}

async function main(): Promise<void> {
  // Acquire before any recovery: another live worker must never be "recovered".
  const release = acquireWorkerLock(env.databasePath);
  process.once("exit", release);
  const assemblyRecovery = setInterval(() => {
    try { recoverStaleCoverAssemblies(); }
    catch (error) { logger.error("Stale cover assembly recovery failed", { error: String(error) }); }
  }, 30_000);
  assemblyRecovery.unref();
  let homeRefresh: Promise<void> | undefined;
  try {
    recoverInterruptedStockJob();
    recoverInterruptedCoverArchiveJobs();
    purgeExpiredSessions();
    logger.info("Bookshelf worker started");
    homeRefresh = refreshCookieHomes(shutdown.signal);
    let lastCleanup = Date.now();
    while (!shutdown.signal.aborted) {
      let worked = false;
      worked = (await processNextStockRefreshJob()) || worked;
      if (!shutdown.signal.aborted) worked = (await processNextCoverArchiveJob()) || worked;
      if (!shutdown.signal.aborted) worked = (await processNextMetadataEnrichmentJob()) || worked;
      if (Date.now() - lastCleanup > 60 * 60 * 1000) {
        purgeExpiredSessions();
        lastCleanup = Date.now();
      }
      if (!worked) await sleep(750);
    }
    logger.info("Bookshelf worker stopped");
  } finally {
    clearInterval(assemblyRecovery);
    shutdown.abort();
    await homeRefresh;
    process.off("exit", release);
    release();
  }
}

main().catch((error) => {
  logger.error("Worker terminated", { error: error instanceof Error ? error.stack ?? error.message : String(error) });
  process.exitCode = 1;
});
