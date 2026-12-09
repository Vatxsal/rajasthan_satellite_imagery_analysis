import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireVhr(request, "vhr.view");
  if (isVhrError(access)) return access;
  try {
    const comparison = await access.store.getComparison(params.id);
    if (!comparison) throw apiError(404, "COMPARISON_NOT_FOUND", "Comparison not found.");
    const [imageA, imageB, events] = await Promise.all([
      access.store.getImage(comparison.image_a),
      access.store.getImage(comparison.image_b),
      access.store.listComparisonEvents(comparison.id),
    ]);
    return NextResponse.json({ comparison, imageA, imageB, events });
  } catch (error) {
    return errorResponse(error);
  }
}
