import { requireApiAdmin } from "@/features/auth/authorization";
import { getWorkerStatus } from "@/features/inventory/worker-status";
import { jsonError } from "@/lib/http";

export async function GET() {
  try {
    const user = await requireApiAdmin();
    return Response.json(getWorkerStatus(user.id), { headers: { "cache-control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
