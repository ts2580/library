import { processNextCoverArchiveJob } from "@/features/backup/archive";
import { processNextMetadataEnrichmentJob } from "@/features/books/enrichment-job";

export async function processOtherJobs(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const cover = await processNextCoverArchiveJob();
  const metadata = !signal?.aborted && await processNextMetadataEnrichmentJob();
  return cover || metadata;
}
