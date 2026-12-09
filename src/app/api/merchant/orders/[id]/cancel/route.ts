import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { cancelOrder } from "@/lib/order-cancellation";
import { ApiError, fail, rateLimit, readJson, recordAudit, requireBusiness, sameOrigin } from "@/lib/server";
import { isUuid } from "@/lib/validation/primitives";

export const dynamic = "force-dynamic";
const ORDER_CODE = /^[A-Za-z0-9_-]{4,64}$/;

/** Cancel/reject an order with a reason and an optional refund request. Paired outlets stay upstream. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    sameOrigin(request);
    await rateLimit(request, "order-cancel", 15);
    const { user, business } = await requireBusiness("orders.write");
    const { id } = await params;
    // Paired ids are alphanumeric order codes; local ids remain UUIDs (enforced in the service).
    if (!isUuid(id) && !ORDER_CODE.test(id)) throw new ApiError("Order not found.", 404);
    const body = await readJson<{ expectedStatus?: unknown; nextStatus?: unknown; reason?: unknown; refundPaise?: unknown; idempotencyKey?: unknown; fulfilmentChannel?: unknown }>(request, 4096);
    const result = await cancelOrder({
      businessId: business.id, actorId: user.id, orderId: id,
      expectedStatus: body.expectedStatus, nextStatus: body.nextStatus,
      reason: body.reason, refundPaise: body.refundPaise,
      idempotencyKey: body.idempotencyKey, fulfilmentChannel: body.fulfilmentChannel,
    });
    after(async () => {
      await recordAudit({ request, event: "order.cancel", outcome: "success", businessId: business.id, detail: { orderId: id, status: result.status, refundRequested: result.refundRequested } });
    });
    return NextResponse.json(result);
  } catch (error) { return fail(error, request); }
}
