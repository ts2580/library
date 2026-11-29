import { z } from "zod";
import { requireApiAdmin } from "@/features/auth/authorization";
import { addStockToBasket } from "@/features/inventory/cart";
import { assertSameOrigin, jsonError } from "@/lib/http";

const selection = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  offerId: z.string().regex(/^\d{1,20}$/),
  price: z.string().min(1).max(32),
  grade: z.string().min(1).max(64)
}).strict();

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireApiAdmin();
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return Response.json({ message: "JSON 요청이 필요합니다." }, { status: 415 });
    }
    const stock = selection.parse(await request.json().catch(() => null));
    const status = await addStockToBasket(user.id, stock);
    return Response.json({ status }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return jsonError(error, "알라딘 장바구니 요청을 확인하지 못했습니다.");
  }
}
